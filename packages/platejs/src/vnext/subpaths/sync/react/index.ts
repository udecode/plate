import { type ReactNode, type RefObject, useMemo, useState } from 'react';

import type { Editor } from '../../../core';
import {
  type SyncApi,
  type SyncKeptItem,
  SyncPlugin,
  type SyncPluginOptions,
  type SyncRemoteCursor,
  type SyncRemotePointer,
  type SyncRemoteRecordSelection,
  type SyncRemoteReservation,
  type SyncRemoteViewport,
  type SyncStatus,
} from '../../../sync';
import { type ReactPluginConfigOptions, toReactPlugin } from '../../react';

export interface SyncViewportRect {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

export interface SyncRangeRects {
  readonly boundingRect: SyncViewportRect;
  readonly focusRect: SyncViewportRect | null;
  readonly rects: readonly SyncViewportRect[];
}

export interface SyncRangeGeometry extends SyncRangeRects {
  readonly clipRect: SyncViewportRect | null;
  readonly visible: SyncRangeRects | null;
}

export interface UseSyncRemoteCursorGeometryOptions {
  readonly editableRef: RefObject<HTMLElement | null>;
  readonly editor?: Editor | null;
}

export interface UseSyncRemotePointerOptions {
  readonly editor?: Editor | null;
  readonly surface?: string;
}

export interface UseSyncRemoteViewportOptions {
  readonly editor?: Editor | null;
  readonly surface?: string;
}

export interface SyncReactMapContext {
  readonly api: SyncApi;
  readonly editor: Editor;
}

export interface SyncReactDecorationContext {
  readonly decoration: Readonly<{
    attributes?: Readonly<Record<string, unknown>>;
    key: string;
  }>;
}

export interface SyncReactSlotContext {
  readonly editableRef: RefObject<HTMLDivElement | null>;
}

export interface SyncReactMappedConfig {
  readonly decorate?: Readonly<{
    attributes?: (
      ctx: SyncReactDecorationContext
    ) => Readonly<Record<string, unknown>> | undefined;
  }>;
  readonly slots?: Readonly<{
    afterEditable?: (ctx: SyncReactSlotContext) => ReactNode;
    beforeEditable?: (ctx: SyncReactSlotContext) => ReactNode;
  }>;
}

const baseSyncReactPlugin = toReactPlugin(SyncPlugin);

export const SyncReactPlugin = Object.assign({}, baseSyncReactPlugin, {
  create: (options?: SyncPluginOptions) =>
    baseSyncReactPlugin.configure((options ?? {}) as ReactPluginConfigOptions),
  map: (mapper: (ctx: SyncReactMapContext) => SyncReactMappedConfig) => {
    void mapper;
    return SyncReactPlugin;
  },
});

export const remoteCursorDecoration = Object.freeze({
  decorate: {
    static: false,
  },
  id: 'remote-cursor',
});

const EMPTY_SYNC_KEPT: readonly SyncKeptItem[] = Object.freeze([]);
const EMPTY_STRING_IDS: readonly string[] = Object.freeze([]);
const DEFAULT_SYNC_STATUS: SyncStatus = Object.freeze({
  access: 'edit',
  connection: 'connected',
  decide: true,
  stalled: false,
  unsent: 0,
  version: 0,
});

export function useSyncApi(_editor?: Editor | null): SyncApi | null {
  return useState<SyncApi | null>(null)[0];
}

export function useSyncKept(_editor?: Editor | null): readonly SyncKeptItem[] {
  return useMemo(() => EMPTY_SYNC_KEPT, []);
}

export function useSyncStatus(_editor?: Editor | null): SyncStatus {
  return useMemo(() => DEFAULT_SYNC_STATUS, []);
}

export function useSyncRemoteCursorIds(
  _editor?: Editor | null
): readonly string[] {
  return useMemo(() => EMPTY_STRING_IDS, []);
}

export function useSyncRemoteCursor(
  _peer: string,
  _editor?: Editor | null
): SyncRemoteCursor | null {
  return useState<SyncRemoteCursor | null>(null)[0];
}

export function useSyncRemoteCursorGeometry(
  _peer: string,
  _options: UseSyncRemoteCursorGeometryOptions
): SyncRangeGeometry | null {
  return useState<SyncRangeGeometry | null>(null)[0];
}

export function useSyncRemotePointerIds(
  _options?: UseSyncRemotePointerOptions
): readonly string[] {
  return useMemo(() => EMPTY_STRING_IDS, []);
}

export function useSyncRemotePointer(
  _peer: string,
  _options?: UseSyncRemotePointerOptions
): SyncRemotePointer | null {
  return useState<SyncRemotePointer | null>(null)[0];
}

export function useSyncRemoteViewportIds(
  _options?: UseSyncRemoteViewportOptions
): readonly string[] {
  return useMemo(() => EMPTY_STRING_IDS, []);
}

export function useSyncRemoteViewport(
  _peer: string,
  _options?: UseSyncRemoteViewportOptions
): SyncRemoteViewport | null {
  return useState<SyncRemoteViewport | null>(null)[0];
}

export function useSyncRemoteFollowerIds(
  _targetPeer?: string,
  _editor?: Editor | null
): readonly string[] {
  return useMemo(() => EMPTY_STRING_IDS, []);
}

export function useSyncRemoteSpotlightIds(
  _options?: UseSyncRemoteViewportOptions
): readonly string[] {
  return useMemo(() => EMPTY_STRING_IDS, []);
}

export function useSyncRemoteReservationIds(
  _editor?: Editor | null
): readonly string[] {
  return useMemo(() => EMPTY_STRING_IDS, []);
}

export function useSyncRemoteReservation(
  _peer: string,
  _editor?: Editor | null
): SyncRemoteReservation | null {
  return useState<SyncRemoteReservation | null>(null)[0];
}

export function useSyncRemoteRecordSelectionIds(
  _editor?: Editor | null
): readonly string[] {
  return useMemo(() => EMPTY_STRING_IDS, []);
}

export function useSyncRemoteRecordSelection(
  _peer: string,
  _editor?: Editor | null
): SyncRemoteRecordSelection | null {
  return useState<SyncRemoteRecordSelection | null>(null)[0];
}
