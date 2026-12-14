import type { Server as HttpServer } from "node:http";
import { Server, type Socket } from "socket.io";
import { socketAuthSchema, socketJoinSchema, socketSendSchema, socketReadSchema } from "../modules/messages/schemas/messages.schema.js";
import { credentialFromToken, verifyMessageCredential, getChatAccess, sendMessage, markMessagesRead, MessagesError, type MessageCredential } from "../modules/messages/services/messages.service.js";
import { subscribeMessageEvents, type MessageEvent } from "../modules/messages/services/messages.events.js";
import { messageError } from "../modules/messages/controllers/messages.controller.js";

type ChatAccess = Awaited<ReturnType<typeof getChatAccess>>;
type Peer = { socket: Socket; credential: MessageCredential; chat: ChatAccess | null; generation: number; windowAt: number; count: number; pending: number; typingAt: number };
type Ack = (response: unknown) => void;
const activeServers = new WeakSet<HttpServer>();
const room = (ticketId: string) => `ticket:${ticketId}`;
const fingerprint = (chat: ChatAccess) => `${chat.status}:${chat.priority}:${chat.assignmentId}:${chat.canSend}`;
function reply(ack: unknown, value: unknown): void { if (typeof ack === "function") (ack as Ack)(value); }
function failed(error: unknown) { const { status: _status, ...data } = messageError(error); return { success: false, error: data }; }
function sameChat(peer: Peer, ticketId: string, generation: number): boolean { return peer.socket.connected && peer.generation === generation && peer.chat?.ticketId === ticketId; }
async function clearChat(peer: Peer, notify = false) {
  const previous = peer.chat;
  peer.generation++;
  peer.chat = null;
  if (previous) { await peer.socket.leave(room(previous.ticketId)); if (notify && peer.socket.connected) peer.socket.emit("ticket:access_revoked", { ticketId: previous.ticketId }); }
}
async function refreshPeer(peer: Peer, ticketId: string): Promise<ChatAccess | null> {
  const generation = peer.generation;
  if (!sameChat(peer, ticketId, generation)) return null;
  try {
    const next = await getChatAccess(peer.credential, ticketId);
    if (!sameChat(peer, ticketId, generation)) return null;
    // A previous psychologist must explicitly join again if assigned a new turn.
    if (peer.chat?.side === "PSYCHOLOGIST" && next.assignmentId !== peer.chat.assignmentId) { await clearChat(peer, true); return null; }
    return next;
  } catch (error) {
    if (!sameChat(peer, ticketId, generation)) return null;
    const { status } = messageError(error);
    if (status === 401) { peer.socket.emit("auth:expired", { code: "INVALID_SESSION" }); peer.socket.disconnect(true); }
    else if (status === 403 || status === 404) await clearChat(peer, true);
    return null;
  }
}
function applySnapshot(peer: Peer, next: ChatAccess) {
  const previous = peer.chat;
  if (!previous) return;
  if (fingerprint(previous) !== fingerprint(next)) peer.socket.emit("ticket:updated", { ticketId: next.ticketId });
  if (next.lastSequence > previous.lastSequence) peer.socket.emit("message:new", { ticketId: next.ticketId });
  // Concurrent refreshes can finish out of order; do not regress the sequence.
  peer.chat = { ...next, lastSequence: Math.max(previous.lastSequence, next.lastSequence) };
}
export function attachMessagesSocket(server: HttpServer, origins = (process.env.CORS_ORIGINS ?? "").split(",").map(x => x.trim()).filter(Boolean)) {
  if (activeServers.has(server)) throw new Error("Messages Socket.IO already attached");
  if (origins.includes("*")) throw new Error("Socket.IO requires explicit allowed origins");
  const allowed = new Set(origins);
  const io = new Server(server, {
    path: "/socket.io",
    cors: { origin: origins, methods: ["GET", "POST"] },
    allowRequest: (req, callback) => callback(null, !req.headers.origin || allowed.has(req.headers.origin)),
    maxHttpBufferSize: 64 * 1024,
    perMessageDeflate: false,
  });
  activeServers.add(server);
  const peers = new Map<string, Peer>();
  const credentials = new WeakMap<Socket, MessageCredential>();
  io.use(async (socket, next) => {
    try {
      const { token } = socketAuthSchema.parse(socket.handshake.auth);
      const credential = credentialFromToken(token);
      await verifyMessageCredential(credential);
      credentials.set(socket, credential);
      next();
    } catch (error) { const data = failed(error); const err = new Error(data.error.message); Object.assign(err, { data: data.error }); next(err); }
  });
  async function deliver(event: MessageEvent) {
    const targets = [...peers.values()].filter(peer => peer.chat?.ticketId === event.ticketId);
    await Promise.allSettled(targets.map(async peer => {
      const next = await refreshPeer(peer, event.ticketId);
      if (!next) return;
      // No message body or identity is pushed. REST rechecks access before returning content.
      applySnapshot(peer, next);
      if (event.type === "message:read") peer.socket.emit(event.type, { ticketId: event.ticketId });
    }));
  }
  const unsubscribe = subscribeMessageEvents(event => { void deliver(event).catch(() => undefined); });
  io.on("connection", socket => {
    const credential = credentials.get(socket);
    if (!credential) { socket.disconnect(true); return; }
    const peer: Peer = { socket, credential, chat: null, generation: 0, windowAt: Date.now(), count: 0, pending: 0, typingAt: 0 };
    peers.set(socket.id, peer);
    function run(event: string, fn: (payload: unknown) => Promise<unknown>) {
      socket.on(event, (payload: unknown, ack?: unknown) => {
        if (!socket.connected) return;
        const now = Date.now();
        if (now - peer.windowAt >= 10000) { peer.windowAt = now; peer.count = 0; }
        if (++peer.count > 40 || peer.pending >= 4) { reply(ack, failed(new MessagesError(429, "RATE_LIMIT", "Слишком много запросов"))); return; }
        peer.pending++;
        void (async () => {
          try { const data = await fn(payload); reply(ack, { success: true, data }); }
          catch (error) {
            reply(ack, failed(error));
            if (messageError(error).status === 401) { socket.emit("auth:expired", { code: "INVALID_SESSION" }); socket.disconnect(true); }
          } finally { peer.pending--; }
        })();
      });
    }
    async function joined(ticketId: string) {
      const next = await refreshPeer(peer, ticketId);
      if (!next) throw new MessagesError(403, "CHAT_NOT_JOINED", "Подключитесь к доступному чату");
      applySnapshot(peer, next);
      return next;
    }
    run("ticket:join", async payload => {
      const { ticketId } = socketJoinSchema.parse(payload);
      await clearChat(peer);
      const generation = peer.generation;
      const chat = await getChatAccess(credential, ticketId);
      if (!socket.connected || generation !== peer.generation) throw new MessagesError(409, "JOIN_CHANGED", "Подключение к чату изменилось");
      await socket.join(room(ticketId));
      if (!socket.connected || generation !== peer.generation) throw new MessagesError(409, "JOIN_CHANGED", "Подключение к чату изменилось");
      peer.chat = chat;
      return { ticketId, side: chat.side, canSend: chat.canSend, lastSequence: chat.lastSequence };
    });
    run("ticket:leave", async payload => {
      const { ticketId } = socketJoinSchema.parse(payload);
      if (peer.chat?.ticketId === ticketId) await clearChat(peer);
      return { ticketId };
    });
    run("message:send", async payload => {
      const { ticketId, ...input } = socketSendSchema.parse(payload);
      await joined(ticketId);
      return sendMessage(credential, ticketId, input);
    });
    run("message:read", async payload => {
      const { ticketId, ...input } = socketReadSchema.parse(payload);
      await joined(ticketId);
      return markMessagesRead(credential, ticketId, input);
    });
    for (const event of ["typing:start", "typing:stop"] as const) {
      run(event, async payload => {
        const { ticketId } = socketJoinSchema.parse(payload);
        const sender = await joined(ticketId);
        if (!sender.canSend) throw new MessagesError(409, "CHAT_READ_ONLY", "Чат доступен только для чтения");
        const now = Date.now();
        if (event === "typing:start" && now - peer.typingAt < 1500) return { ticketId };
        peer.typingAt = event === "typing:start" ? now : 0;
        const senderGeneration = peer.generation;
        await Promise.allSettled([...peers.values()].filter(other => other !== peer && other.chat?.ticketId === ticketId).map(async other => {
          const next = await refreshPeer(other, ticketId);
          if (next && next.side !== sender.side && sameChat(peer, ticketId, senderGeneration)) other.socket.emit(event, { ticketId, senderType: sender.side });
        }));
        return { ticketId };
      });
    }
    socket.on("disconnect", () => { peer.generation++; peer.chat = null; peers.delete(socket.id); });
  });
  // Revalidate idle connections and detect changes made by Tickets / Anonymous REST modules.
  let checking = false;
  const timer = setInterval(() => {
    if (checking) return;
    checking = true;
    void Promise.allSettled([...peers.values()].map(async peer => {
      if (peer.chat) { const next = await refreshPeer(peer, peer.chat.ticketId); if (next) applySnapshot(peer, next); }
      else { try { await verifyMessageCredential(peer.credential); } catch (error) { if (messageError(error).status === 401) { peer.socket.emit("auth:expired", { code: "INVALID_SESSION" }); peer.socket.disconnect(true); } } }
    })).finally(() => { checking = false; });
  }, 5000);
  timer.unref();
  server.once("close", () => { clearInterval(timer); unsubscribe(); activeServers.delete(server); });
  return io;
}
