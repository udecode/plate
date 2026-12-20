import { DOMHostPort, type Editor } from '../../core';

const FORWARDED_DOM_PORT_READONLY_GETTER = new WeakMap<object, () => boolean>();

export function forwardParentPort(
  editor: Editor,
  domPortObj: object,
  normViewRoot: string | undefined,
  isReadOnly: () => boolean
) {
  const parentEditorOfView = (editor as { readonly editor?: Editor }).editor;
  const isProjectedView =
    typeof editor.read.view.isProjected === 'function'
      ? Boolean(editor.read.view.isProjected())
      : false;
  const parentSessionForDomPort =
    parentEditorOfView &&
    parentEditorOfView !== editor &&
    normViewRoot === undefined &&
    !isProjectedView
      ? (parentEditorOfView.getSession() as {
          readonly getPort?: (
            token: typeof DOMHostPort
          ) => { readonly isReadOnly?: () => boolean } | undefined;
          readonly replacePort?: (
            token: typeof DOMHostPort,
            impl: unknown
          ) => void;
          readonly unregisterPort?: (
            token: typeof DOMHostPort,
            impl: unknown
          ) => void;
        })
      : null;
  let forwardedParentDomPort: object | null = null;
  if (
    parentSessionForDomPort &&
    typeof parentSessionForDomPort.getPort === 'function' &&
    typeof parentSessionForDomPort.replacePort === 'function'
  ) {
    const existingParentPort = parentSessionForDomPort.getPort(DOMHostPort);
    const existingParentReadOnly = Boolean(
      existingParentPort?.isReadOnly?.() ||
      (existingParentPort &&
        typeof existingParentPort === 'object' &&
        FORWARDED_DOM_PORT_READONLY_GETTER.get(existingParentPort)?.())
    );
    if (!existingParentPort || (existingParentReadOnly && !isReadOnly())) {
      forwardedParentDomPort = new Proxy(domPortObj, {
        get(target, prop) {
          if (prop === 'isReadOnly') return () => false;
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      FORWARDED_DOM_PORT_READONLY_GETTER.set(
        forwardedParentDomPort,
        isReadOnly
      );
      parentSessionForDomPort.replacePort(DOMHostPort, forwardedParentDomPort);
    }
  }

  return () => {
    if (forwardedParentDomPort && parentSessionForDomPort) {
      parentSessionForDomPort.unregisterPort?.(
        DOMHostPort,
        forwardedParentDomPort
      );
    }
  };
}
