/**
 * What Ariya already understands about the people in this turn, put in the prompt
 * so a question about a person is answered from the dynamic, not from a tool label.
 *
 * Measured facts and the written dossiers. Personality scores stay out: they get
 * recited as diagnoses. Counts stay out: they get recited as precision.
 */

import {
	describeEdge,
	describeProfile,
	getAttentionEdge,
	getAttentionProfile,
} from "../../features/social-intelligence/facts/attention";
import {
	describeStrength,
	getConnections,
	getPairFacts,
} from "../../features/social-intelligence/facts/closeness";
import { getPairExchangeNotes } from "../../features/social-intelligence/facts/exchanges";
import { getPairDossier } from "../../features/social-intelligence/understanding/pairDossier";
import type { MemberDossier } from "../../features/social-intelligence/understanding/types";
import type { PostgreSQLManager } from "../../database/PostgreSQLManager";
import { participantsNotOptedOutSql, textNamesOptedOut, userNotOptedOutSql } from "../../features/privacy/optOut";
import { SLUR_PATTERN } from "../../features/user-personas/personaPrompt";

const MAX_OTHERS = 2;
const MAX_CONNECTIONS = 6;
const MAX_NOTES = 4;
const MAX_CONVERSATIONS = 3;
const CLIP = 420;

interface MemberName {
	user_id: string;
	name: string;
	aliases: string[];
}

export interface TurnPeople {
	speakerId: string;
	content: string;
	replyToAuthorId?: string;
}

export interface PersonRead {
	id: string;
	name: string;
	identity?: string;
	voice?: string;
	people?: string;
	social?: string;
	recent?: string;
	interests?: string;
	connections?: string[];
	attention?: string[];
}

export interface PairRead {
	left: string;
	right: string;
	closeness?: string;
	edge?: string[];
	dynamic?: string;
	history?: string;
	tone?: string;
	notes?: string[];
	conversations?: string[];
}

function clip(text: string, max = CLIP): string {
	const flat = text
		.replace(/\s+/g, " ")
		.replace(/\s*\(\d+\s*outgoing,\s*\d+\s*incoming\)/gi, "")
		.replace(/\s*\(\d+\s*\/\s*\d+\)/g, "")
		.trim();
	const masked = flat.replace(new RegExp(SLUR_PATTERN.source, "gi"), "[slur]");
	return masked.length <= max ? masked : `${masked.slice(0, max - 1)}…`;
}

function dated(date: Date): string {
	return new Date(date).toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
		timeZone: "America/New_York",
	});
}

/** Speaker, then mentions, then the reply target, then members named in the text. */
export function peopleInTurn(members: MemberName[], turn: TurnPeople): string[] {
	const found: string[] = [];
	const add = (id?: string) => {
		if (id && !found.includes(id)) found.push(id);
	};
	add(turn.speakerId);
	for (const match of turn.content.matchAll(/<@!?(\d+)>/g)) add(match[1]);
	add(turn.replyToAuthorId);
	const text = turn.content.toLowerCase();
	for (const member of members) {
		const named = member.aliases.some((alias) => {
			const word = alias.toLowerCase();
			return (
				word.length >= 3 &&
				new RegExp(
					`(^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`,
					"u",
				).test(text)
			);
		});
		if (named) add(member.user_id);
	}
	return found.filter(
		(id) => id === turn.speakerId || members.some((member) => member.user_id === id),
	);
}

function section(title: string, body?: string): string[] {
	return body ? [`${title}: ${body}`] : [];
}

function renderPerson(person: PersonRead, role: string): string {
	const lines = [`${role}: ${person.name} (<@${person.id}>)`];
	lines.push(...section("Who they are", person.identity));
	lines.push(...section("How they talk", person.voice));
	lines.push(...section("What they care about", person.interests));
	lines.push(...section("Who they are with", person.people));
	lines.push(...section("Where they sit", person.social));
	lines.push(...section("Lately", person.recent));
	if (person.connections?.length) {
		lines.push("Closest, from how they actually interact:");
		lines.push(...person.connections.map((line) => `- ${line}`));
	}
	if (person.attention?.length) {
		lines.push(...person.attention.map((line) => `- ${line}`));
	}
	return lines.join("\n");
}

function renderPair(pair: PairRead): string {
	const lines = [`Between ${pair.left} and ${pair.right}:`];
	if (pair.closeness) lines.push(`- ${pair.closeness}`);
	if (pair.dynamic) lines.push(`- Dynamic: ${pair.dynamic}`);
	if (pair.history) lines.push(`- History: ${pair.history}`);
	if (pair.tone) lines.push(`- Tone: ${pair.tone}`);
	if (pair.edge?.length) lines.push(...pair.edge.map((line) => `- ${line}`));
	if (pair.notes?.length) {
		lines.push("- How they actually treat each other, newest first:");
		lines.push(...pair.notes.map((line) => `  - ${line}`));
	}
	if (pair.conversations?.length) {
		lines.push("- Shared conversations:");
		lines.push(...pair.conversations.map((line) => `  - ${line}`));
	}
	return lines.join("\n");
}

/** The block that goes in the prompt. Empty when there is nothing grounded to say. */
export function renderTurnUnderstanding(
	speaker: PersonRead,
	others: PersonRead[],
	pairs: PairRead[],
): string {
	const body = [
		renderPerson(speaker, "The person asking"),
		...others.map((person) => renderPerson(person, "Someone they are asking about")),
		...pairs.map(renderPair),
	].filter((block) => block.includes("\n") || block.includes(": "));
	if (pairs.length === 0 && !speaker.identity && !speaker.connections?.length && !speaker.attention?.length) {
		const otherHasDepth = others.some(
			(person) => person.identity || person.people || person.social || person.recent,
		);
		if (!otherHasDepth) return "";
	}
	return [
		"What you understand about the people in this turn. Memory, not a script. When they ask who someone is or how people are, answer from the specific dynamic here: who reaches, who holds back, what they actually do together, what is recent, what is one-sided. Do not recite this. Do not flatten it to a label.",
		...body,
	].join("\n\n");
}

function readDossier(dossier: MemberDossier | null | undefined): Pick<
	PersonRead,
	"identity" | "voice" | "people" | "social" | "recent" | "interests"
> {
	if (!dossier) return {};
	return {
		identity: dossier.identity ? clip(dossier.identity) : undefined,
		voice: dossier.voice ? clip(dossier.voice, 280) : undefined,
		people: dossier.people ? clip(dossier.people) : undefined,
		social: dossier.social_position ? clip(dossier.social_position) : undefined,
		recent: dossier.recent ? clip(dossier.recent) : undefined,
		interests: dossier.interests?.length
			? clip(dossier.interests.slice(0, 8).join(", "), 240)
			: undefined,
	};
}

async function loadNames(
	db: PostgreSQLManager,
	guildId: string,
): Promise<MemberName[]> {
	const result = await db.query(
		`SELECT user_id, COALESCE(nick, display_name, global_name, username) AS name,
			ARRAY_REMOVE(ARRAY[nick, display_name, global_name, username], NULL) AS aliases
		FROM members m WHERE m.guild_id = $1 AND m.bot = false AND ${userNotOptedOutSql("m.user_id")}`,
		[guildId],
	);
	return result.success && result.data ? result.data : [];
}

async function loadDossiers(
	db: PostgreSQLManager,
	guildId: string,
	ids: string[],
): Promise<Map<string, MemberDossier>> {
	const result = await db.query(
		`SELECT user_id, dossier FROM user_profiles
		WHERE guild_id = $1 AND user_id = ANY($2::text[]) AND dossier IS NOT NULL AND ${userNotOptedOutSql("user_profiles.user_id")}`,
		[guildId, ids],
	);
	const map = new Map<string, MemberDossier>();
	if (result.success && result.data) {
		// A dossier written before someone opted out can still name them: it is not read until it is written again.
		const identities = await db.optedOutIdentities();
		for (const row of result.data as Array<{ user_id: string; dossier: MemberDossier }>) {
			if (textNamesOptedOut(JSON.stringify(row.dossier), identities)) continue;
			map.set(row.user_id, row.dossier);
		}
	}
	return map;
}

async function loadPair(
	db: PostgreSQLManager,
	guildId: string,
	left: MemberName,
	right: MemberName,
): Promise<PairRead> {
	const [facts, edge, written, notes, conversations] = await Promise.all([
		getPairFacts(db, guildId, left.user_id, right.user_id),
		getAttentionEdge(db, guildId, left.user_id, right.user_id),
		getPairDossier(db, guildId, left.user_id, right.user_id),
		getPairExchangeNotes(db, guildId, left.user_id, right.user_id, MAX_NOTES),
		db.query(
			`SELECT start_time, topic_label, summary FROM conversation_segments
			WHERE guild_id = $1 AND $2 = ANY(participants) AND $3 = ANY(participants) AND ${participantsNotOptedOutSql("participants")}
				AND summary IS NOT NULL
			ORDER BY start_time DESC LIMIT $4`,
			[guildId, left.user_id, right.user_id, MAX_CONVERSATIONS],
		),
	]);
	const rows =
		conversations.success && conversations.data
			? (conversations.data as Array<{
					start_time: Date;
					topic_label: string | null;
					summary: string;
				}>)
			: [];
	return {
		left: left.name,
		right: right.name,
		closeness: facts ? describeStrength(facts) : undefined,
		edge: edge ? describeEdge(edge).map((line) => clip(line, 240)) : undefined,
		dynamic: written?.dossier.dynamic ? clip(written.dossier.dynamic) : undefined,
		history: written?.dossier.history ? clip(written.dossier.history) : undefined,
		tone: written?.dossier.tone ? clip(written.dossier.tone) : undefined,
		notes: notes.map(
			(note) =>
				`${dated(note.start_time)} ${note.from_user === left.user_id ? left.name : right.name} → ${note.from_user === left.user_id ? right.name : left.name} [${note.tone}] ${clip(note.note, 180)}`,
		),
		conversations: rows.map((row) => {
			const topic = row.topic_label ? `${row.topic_label}: ` : "";
			return `${dated(new Date(row.start_time))} ${topic}${clip(row.summary, 220)}`;
		}),
	};
}

/**
 * Grounded read of the speaker and whoever this message is about.
 * Returns "" when the database has nothing, so the turn still answers from the thread.
 */
export async function buildTurnUnderstanding(
	db: PostgreSQLManager,
	guildId: string,
	turn: TurnPeople,
): Promise<string> {
	if (!db.isConnected()) return "";
	const optedOut = await db.optedOutUserIds();
	// A member who opted out is not read at all: no card for them, and nobody's block names them.
	if (optedOut.has(turn.speakerId)) return "";
	try {
		const members = await loadNames(db, guildId);
		const byId = new Map(members.map((member) => [member.user_id, member]));
		const ids = peopleInTurn(members, turn);
		const speaker = byId.get(turn.speakerId) ?? {
			user_id: turn.speakerId,
			name: "them",
			aliases: [],
		};
		const others = ids
			.filter((id) => id !== turn.speakerId)
			.slice(0, MAX_OTHERS)
			.map((id) => byId.get(id))
			.filter((member): member is MemberName => !!member);

		const dossiers = await loadDossiers(db, guildId, [speaker.user_id, ...others.map((m) => m.user_id)]);
		const [connections, attention, pairs] = await Promise.all([
			getConnections(db, guildId, speaker.user_id, MAX_CONNECTIONS + optedOut.size).then((list) =>
				list.filter((connection) => !optedOut.has(connection.user_id)).slice(0, MAX_CONNECTIONS),
			),
			getAttentionProfile(db, guildId, speaker.user_id),
			Promise.all(others.map((other) => loadPair(db, guildId, speaker, other))),
		]);
		const [first, second] = others;
		if (first && second) {
			pairs.push(await loadPair(db, guildId, first, second));
		}

		const person = (member: MemberName, withGraph: boolean): PersonRead => ({
			id: member.user_id,
			name: member.name,
			...readDossier(dossiers.get(member.user_id)),
			connections: withGraph
				? connections.map(
						(connection) =>
							`${connection.name} (<@${connection.user_id}>): ${describeStrength(connection)}`,
					)
				: undefined,
			attention: withGraph && attention ? describeProfile(attention).map((line) => clip(line, 240)) : undefined,
		});

		return renderTurnUnderstanding(
			person(speaker, true),
			others.map((member) => person(member, false)),
			pairs.filter(
				(pair) =>
					pair.closeness ||
					pair.dynamic ||
					pair.edge?.length ||
					pair.notes?.length ||
					pair.conversations?.length,
			),
		);
	} catch (error) {
		console.error("🔸 Failed to load turn understanding:", error);
		return "";
	}
}
