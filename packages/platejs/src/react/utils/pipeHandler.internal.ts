import type React from 'react';

import { isAuthoredPreview, type Value } from '../../facade';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import {
  type DOMHandlerName,
  type DOMHandlerProp,
  getDOMHandlerName,
} from '../../internal/plugin/domHandlers';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import { withPluginContext } from '../../lib/plugin/createPluginContext.internal';
import type {
  Editor,
  InternalReactEditorWithInstalledPlugins,
} from '../editor/Editor';
import {
  type RuntimeEditableHandlerContext as EditableHandlerContext,
  getHandlerView,
} from '../internal/plite-components';
import type { AnyResolvedPlugin } from '../plugin';
import type { DOMHandlers } from '../plugin/DOMHandlers';

type DOMHandlerEvent<K extends DOMHandlerProp> = K extends 'onDOMBeforeInput'
  ? InputEvent
  : K extends keyof React.DOMAttributes<Element>
    ? Parameters<NonNullable<React.DOMAttributes<Element>[K]>>[0]
    : React.SyntheticEvent;

type EditableDOMEventCallback<K extends DOMHandlerProp> = (
  event: DOMHandlerEvent<K>,
  context: EditableHandlerContext
) => boolean | void;

type GenericPluginDOMHandler = (
  context: Record<string, unknown>
) => boolean | void;

type PluginWithDOMHandlers = AnyResolvedPlugin & {
  on?: Partial<Record<DOMHandlerName, GenericPluginDOMHandler>> & DOMHandlers;
};

const convertDomEventToSyntheticEvent = (
  domEvent: Event
): React.SyntheticEvent<unknown, unknown> => {
  let propagationStopped = false;

  return {
    ...domEvent, // oxlint-disable-line typescript/no-misused-spread -- [P0 behavior-boundary] This fixture intentionally projects a class-backed host value into a plain synthetic object.
    bubbles: domEvent.bubbles,
    cancelable: domEvent.cancelable,
    currentTarget: domEvent.currentTarget as EventTarget,
    defaultPrevented: domEvent.defaultPrevented,
    eventPhase: domEvent.eventPhase,
    isTrusted: domEvent.isTrusted,
    nativeEvent: domEvent,
    target: domEvent.target as EventTarget,
    timeStamp: domEvent.timeStamp,
    type: domEvent.type,
    isDefaultPrevented: () => domEvent.defaultPrevented,
    isPropagationStopped: () => propagationStopped,
    persist: () => {
      throw new Error(
        'persist is not implemented for synthetic events created using convertDomEventToSyntheticEvent'
      );
    },
    preventDefault: () => {
      // native-override: Forward SyntheticEvent.preventDefault() to the wrapped native DOM event.
      domEvent.preventDefault();
    },
    stopPropagation: () => {
      propagationStopped = true;
      domEvent.stopPropagation();
    },
  };
};

const isHandledEventDefaultPrevented = (
  event: Event | React.SyntheticEvent
): boolean => {
  if (
    'isDefaultPrevented' in event &&
    typeof event.isDefaultPrevented === 'function'
  ) {
    const { nativeEvent } = event as {
      nativeEvent?: { defaultPrevented?: boolean };
    };

    return event.isDefaultPrevented() || Boolean(nativeEvent?.defaultPrevented);
  }

  return Boolean((event as Event).defaultPrevented);
};

const isHandledEventPropagationStopped = (
  event: Event | React.SyntheticEvent
): boolean => {
  if (
    'isPropagationStopped' in event &&
    typeof event.isPropagationStopped === 'function'
  ) {
    return event.isPropagationStopped();
  }

  // Native Event has no non-deprecated propagation-stopped getter.
  // oxlint-disable-next-line typescript/no-deprecated
  return Boolean((event as Event).cancelBubble);
};

const isHandledEventCancelled = (
  event: Event | React.SyntheticEvent,
  includePropagation: boolean
): boolean =>
  isHandledEventDefaultPrevented(event) ||
  (includePropagation && isHandledEventPropagationStopped(event));

/** Check if an event is overridden by a handler. */
const isEventHandled = <EventType extends Event | React.SyntheticEvent>(
  event: EventType,
  context: EditableHandlerContext,
  includePropagation: boolean,
  handler?: (
    event: EventType,
    context: EditableHandlerContext
  ) => boolean | void
): boolean | undefined => {
  if (!handler) {
    return undefined;
  }

  const cancelledBefore = isHandledEventCancelled(event, includePropagation);
  // The custom event handler may return a boolean to specify whether the event
  // shall be treated as being handled or not.
  const shouldTreatEventAsHandled = handler(event, context);

  if (shouldTreatEventAsHandled != null) {
    return shouldTreatEventAsHandled;
  }

  return !cancelledBefore && isHandledEventCancelled(event, includePropagation)
    ? true
    : undefined;
};

/**
 * Generic pipe for DOM events.
 *
 * - Get every plugin event by the matching prefixless event name.
 * - If there is no plugin event or editable prop handler for this key, return
 *   `undefined`.
 * - Return a handler calling every plugin event then the prop handler.
 * - Any callback returning true will stop the next callbacks,
 *   including the Plite internal handler.
 */
type PipeHandlerOptions<K extends DOMHandlerProp> = {
  handlerKey: K;
  editableProps?: Partial<Record<K, unknown>> | null;
};

type PipedDOMHandler<K extends DOMHandlerProp> =
  | ((
      event: K extends 'onDOMBeforeInput'
        ? InputEvent
        : DOMHandlerEvent<K> | Event,
      context: EditableHandlerContext
    ) => boolean | void)
  | undefined;

export function pipeHandler<V extends Value, D, K extends DOMHandlerProp>(
  editor: InternalReactEditorWithInstalledPlugins<V, D>,
  options: PipeHandlerOptions<K>
): PipedDOMHandler<K>;
export function pipeHandler<K extends DOMHandlerProp>(
  editor: object,
  { editableProps, handlerKey }: PipeHandlerOptions<K>
): PipedDOMHandler<K> {
  const plateEditor = editor as Editor;
  const rawPropsHandler = editableProps?.[handlerKey];
  const propsHandler =
    typeof rawPropsHandler === 'function'
      ? (rawPropsHandler as EditableDOMEventCallback<K>)
      : undefined;
  const pluginHandlerName = getDOMHandlerName(handlerKey);
  const pluginNames =
    getPlateRuntime(plateEditor).pluginCache.on.dom[handlerKey] ?? [];
  const relevantPlugins: PluginWithDOMHandlers[] = [];

  for (const name of pluginNames) {
    const plugin = getCompiledPlatePlugin(plateEditor, name) as
      | PluginWithDOMHandlers
      | undefined;

    if (plugin?.on?.[pluginHandlerName]) {
      relevantPlugins.push(plugin);
    }
  }

  if (relevantPlugins.length === 0 && !propsHandler) return undefined;

  return (event, context) => {
    const view = getHandlerView(context);
    const handledEvent = (
      event instanceof Event && handlerKey !== 'onDOMBeforeInput'
        ? convertDomEventToSyntheticEvent(event)
        : event
    ) as DOMHandlerEvent<K>;

    const readOnly =
      view.read.view.isBlocksReadOnly() || isAuthoredPreview(view);
    const includePropagation = handlerKey !== 'onKeyDown';
    let explicitlyUnhandled = false;
    const eventIsHandled = relevantPlugins.some((plugin) => {
      if (isEditOnly(readOnly, plugin, 'on')) {
        return false;
      }

      const pluginHandler = plugin.on?.[pluginHandlerName];

      if (typeof pluginHandler !== 'function') return false;

      const cancelledBefore = isHandledEventCancelled(
        handledEvent,
        includePropagation
      );
      const shouldTreatEventAsHandled = pluginHandler(
        withPluginContext(view, plugin, {
          event: handledEvent,
        })
      );

      if (shouldTreatEventAsHandled != null) {
        if (!shouldTreatEventAsHandled) {
          explicitlyUnhandled = true;
        }

        return shouldTreatEventAsHandled;
      }

      return (
        !cancelledBefore &&
        isHandledEventCancelled(handledEvent, includePropagation)
      );
    });

    if (eventIsHandled) return true;

    if (propsHandler) {
      const propHandled = isEventHandled(
        handledEvent,
        context,
        includePropagation,
        propsHandler
      );

      if (propHandled != null) return propHandled;
    }

    return explicitlyUnhandled ? false : undefined;
  };
}
