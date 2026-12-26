import type { BindOptions, Preview, Scope, Space } from '@yopo/bookmark-core';

export type { Preview, Scope, Space };

// Native Host requests and the worker's internal queue never pass through the popup.
export interface Status {
  active?: string;
  scope: Scope;
  spaces?: Space[];
  newSpaces: Space[];
  count?: number;
  pending: number;
  lastSync?: number | null;
  problem?: string | null;
  paused?: boolean;
  missing: { id: string; title: string }[];
  job: { type: string; done: number; total: number } | null;
}

export interface BindRequest extends BindOptions {
  cmd: 'bind';
}

export type PopupRequest =
  | { cmd: 'status' }
  | { cmd: 'open' }
  | { cmd: 'preview'; scope?: Scope }
  | BindRequest
  | { cmd: 'attach'; id: string }
  | { cmd: 'switch'; id: string }
  | { cmd: 'sync'; approved?: string[] }
  | { cmd: 'pause' }
  | { cmd: 'resume' };

export type PopupResult = Status | Preview | Record<string, never>;
export type PopupResponse = { result: PopupResult } | { error: string };
