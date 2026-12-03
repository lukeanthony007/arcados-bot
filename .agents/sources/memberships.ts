// ariya-bot's memberships, fed only by the bot's own items (src/features/animus/items.ts): one JSON line an item, already in this kind's field names
// and spelled as the kind types them. A field an item has null for is removed from the entity, so the bot builds every item whole.
export const source = {
	kind: "membership",
	parse(body) {
		const rows = [];
		for (const line of new TextDecoder().decode(body).split("\n")) {
			if (!line) continue;
			const item = JSON.parse(line);
			const values = {};
			for (const [field, value] of Object.entries(item)) if ((typeof value === "string" && value !== "") || typeof value === "number") values[field] = value;
			rows.push({ values });
		}
		return { rows, unread: 0 };
	},
};
