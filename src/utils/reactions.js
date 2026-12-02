// What a vector-sdk-js reaction event is about, flattened (Python's raw reaction payload).
export function reactionInfo(reaction, user) {
  const m = reaction.message;
  return { messageId: String(m.id), emoji: String(reaction.emoji?.toString?.() ?? reaction.emoji?.name ?? ""), userId: String(user?.id ?? ""), guild: m.guild ?? null, channel: m.channel ?? null, guildId: m.guildId ?? m.guild?.id ?? null };
}
