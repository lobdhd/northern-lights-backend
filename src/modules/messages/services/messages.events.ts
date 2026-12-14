export type MessageEvent = { type: "message:new" | "message:read" | "ticket:updated"; ticketId: string };
type Listener = (event: MessageEvent) => void;
const listeners = new Set<Listener>();
export function subscribeMessageEvents(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
// Notifications are best effort; a committed message must never become a failed HTTP response.
export function publishMessageEvent(event: MessageEvent): void {
  for (const listener of listeners) { try { listener(event); } catch { /* REST remains authoritative */ } }
}
