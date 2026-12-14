import type { EditorRoot } from '../playwright/types';
import type { DeviceWitnessGesture } from './witness';

type DeviceRunCommon = {
  appURL: string;
  buildFingerprint: string | null;
  /** The adb serial of an Android device, or the UDID of an iPhone simulator. */
  serial: string;
  wwwURL: string | null;
};

export type AndroidRunState = DeviceRunCommon & {
  chromePid: string;
  endpoint: string;
  gboardVersion: string;
  platform: 'android';
  targetId: string;
};

export type IosRunState = DeviceRunCommon & {
  pageId: number;
  platform: 'ios';
  xctestrun: string;
};

/** What globalSetup records per serial for workers to reattach. */
export type DeviceRunState = AndroidRunState | IosRunState;

export const DEVICE_STATE_PATH = 'test-results/device/state.json';

export type DevicePoint = { x: number; y: number };

export type DeviceToolbar = 'fixed' | 'keyboard';

export const TOOLBAR_SELECTORS: Record<DeviceToolbar, string> = {
  fixed: '[data-slot="fixed-toolbar"]',
  keyboard: '[data-slot="keyboard-toolbar"]',
};

/** An element on the current page, found again on every read. */
export type DeviceQuery =
  | { button: RegExp | string; within?: DeviceQuery }
  | { css: string; index?: number; within?: DeviceQuery }
  | { menuItem: RegExp | string }
  | { testId: string }
  | { text: string }
  | { toolbar: DeviceToolbar };

export type DeviceFocusRegion =
  | 'body'
  | 'editor'
  | 'fixed-toolbar'
  | 'keyboard-toolbar'
  | 'menu'
  | 'other';

export type DeviceEditableDomSelection = {
  anchorOffset: number;
  anchorText: string;
  collapsed: boolean;
  focusOffset: number;
  focusText: string;
  selectedText: string;
};

export type DeviceEditableDomSnapshot = {
  blocks: string[];
  focused: boolean;
  selection: DeviceEditableDomSelection | null;
  text: string | null;
};

export type DeviceFocusSnapshot = {
  editorFocused: boolean;
  menuOpen: boolean;
  region: DeviceFocusRegion;
};

export type DeviceRectSnapshot = {
  bottom: number;
  height: number;
  left: number;
  right: number;
  top: number;
  width: number;
};

export type DevicePhoneItem = {
  box: [number, number, number, number];
  name: string;
};

export type DeviceScrollSnapshot = {
  containerTop: number;
  scrollY: number;
};

export type DeviceViewportSnapshot = {
  devicePixelRatio: number;
  height: number;
  innerHeight: number;
  innerWidth: number;
  keyboardShown: boolean;
  offsetLeft: number;
  offsetTop: number;
  pageTop: number;
  scale: number;
  screenHeight: number;
  scrollY: number;
  width: number;
};

export type DevicePage = {
  find: (query: DeviceQuery) => EditorRoot;
  /** Load a URL in the owned tab and wait for its load event. */
  open: (url: string) => Promise<void>;
};

/** Touches at CSS points of the current page's layout viewport. */
export type DeviceScreen = {
  doubleTap: (point: DevicePoint) => Promise<void>;
  phoneItems: () => Promise<DevicePhoneItem[]>;
  press: (point: DevicePoint, ms: number) => Promise<void>;
  afterLoad: () => Promise<void>;
  settle: () => Promise<void>;
  swipe: (from: DevicePoint, to: DevicePoint) => Promise<void>;
  tap: (point: DevicePoint) => Promise<void>;
  tapScreen: (point: DevicePoint) => Promise<void>;
  toScreen: (point: DevicePoint) => Promise<DevicePoint>;
};

export type DeviceGesture = (
  step: DeviceWitnessGesture,
  /** Makes the gesture; it returns the gesture it made when that differs from `step`. */
  act: () => DeviceWitnessGesture | Promise<DeviceWitnessGesture | void> | void
) => Promise<void>;

/**
 * A product bug the lane reproduces. The case passes only while `read`
 * returns `observed`; the desired value means the bug is fixed and any other
 * value is a different failure, and both fail the case.
 */
export type DeviceKnownFailure<T> = {
  desired: T;
  /** The local issue draft that describes the bug. */
  issue: string;
  name: string;
  observed: T;
  read: () => Promise<T>;
};
