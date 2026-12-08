import { EventEmitter } from "node:events";

export const DEFAULT_SOCKET: string;
export const PROTOCOL_VERSION: 1;

export class TouchBarError extends Error {
  readonly code: string;
  readonly detail: string;
  constructor(code: string, message: string);
}

export interface TouchBarClientOptions {
  socketPath?: string;
  client?: string;
  reconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
}

export interface ServerInfo {
  ok: true;
  version: number;
  server: string;
  width: number;
  height: number;
  capabilities: string[];
}

export interface SlotInfo {
  name: string;
  width: number;
  height: number;
  layer: number;
  visible: boolean;
  claimed: boolean;
  mine: boolean;
  owner: string | null;
}

export interface DynamicLayerInfo {
  layer: number;
  mine: boolean;
  owner: string | null;
}

export interface ListReply {
  ok: true;
  width: number;
  height: number;
  active_layer: number;
  layers: number;
  dynamic_layers: DynamicLayerInfo[];
  slots: SlotInfo[];
}

export interface LayoutButton {
  text?: string;
  icon?: string;
  slot?: string;
  key?: string | string[];
  width?: number;
  fallback_text?: string;
  fallback_icon?: string;
  outline?: boolean;
  wake?: boolean;
  press_feedback?: boolean;
}

export interface LayoutSlotPlacement {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  visible: boolean;
}

export interface SetLayoutReply {
  ok: true;
  layer: number;
  slots: LayoutSlotPlacement[];
}

export interface Region {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RenderOptions {
  svg: string;
  regions?: Region[];
  ttlMs?: number;
  wait?: boolean;
}

export interface RenderReply {
  ok: true;
  rendered: boolean;
  render_ms?: number;
  superseded?: boolean;
}

export interface SlotEvent {
  event: "slot";
  slot: string;
  width: number;
  height: number;
  layer: number;
  visible: boolean;
}

export interface TouchEvent {
  event: "touch";
  slot: string;
  phase: "down" | "move" | "up" | "cancel";
  x: number;
  y: number;
  region: string | null;
  inside: boolean;
}

export interface TapEvent {
  event: "tap";
  slot: string;
  x: number;
  y: number;
  region: string | null;
}

export interface ExpiredEvent {
  event: "expired";
  slot: string;
}

export interface RevokedEvent {
  event: "revoked";
  slot: string;
}

export type TouchBarEvent = SlotEvent | TouchEvent | TapEvent | ExpiredEvent | RevokedEvent;

export interface PillItem {
  id: string;
  label: string;
  bg?: string;
  fg?: string;
  border?: string;
  weight?: number;
}

export interface PillBarStyle {
  gap?: number;
  radius?: number;
  marginY?: number;
  fontSize?: number;
}

export class TouchBarClient extends EventEmitter {
  readonly socketPath: string;
  readonly clientName: string;
  serverInfo: ServerInfo | null;
  readonly connected: boolean;

  constructor(options?: TouchBarClientOptions);
  connect(): Promise<ServerInfo>;
  close(): void;
  list(): Promise<ListReply>;
  claim(slot: string, options?: { persist?: boolean }): Promise<{ ok: true; slot: string; width: number; height: number }>;
  release(slot: string): Promise<{ ok: true }>;
  setLayout(buttons: LayoutButton[], options?: { layer?: number }): Promise<SetLayoutReply>;
  clearLayout(options?: { layer?: number }): Promise<{ ok: true }>;
  render(slot: string, options: RenderOptions): Promise<RenderReply | null>;
  clear(slot: string): Promise<{ ok: true }>;
  wake(): Promise<{ ok: true; woke: boolean }>;
  debugTouch(phase: "down" | "move" | "up", x: number, y: number): Promise<{ ok: true }>;

  on(event: "ready", listener: (info: ServerInfo) => void): this;
  on(event: "disconnect", listener: () => void): this;
  on(event: "slot", listener: (ev: SlotEvent) => void): this;
  on(event: "touch", listener: (ev: TouchEvent) => void): this;
  on(event: "tap", listener: (ev: TapEvent) => void): this;
  on(event: "expired", listener: (ev: ExpiredEvent) => void): this;
  on(event: "revoked", listener: (ev: RevokedEvent) => void): this;
  on(event: "event", listener: (ev: TouchBarEvent) => void): this;
  on(event: "error", listener: (err: Error) => void): this;
}

export function escapeXml(text: string): string;
export function pillBar(
  width: number,
  height: number,
  items: PillItem[],
  style?: PillBarStyle
): { svg: string; regions: Region[] };
