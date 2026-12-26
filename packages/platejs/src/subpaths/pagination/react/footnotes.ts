export function measureFootnoteDefinitionHeights(
  editable: HTMLElement,
  footnoteDefinitionKeys: ReadonlySet<string> | undefined,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  zoom: number,
  defHeights: Map<string, number>
): void {
  if (!footnoteDefinitionKeys || footnoteDefinitionKeys.size === 0) return;
  const hadMeasuring = editable.hasAttribute(
    'data-editor-pagination-measuring'
  );
  let toggledMeasuring = false;
  try {
    for (const defKey of footnoteDefinitionKeys) {
      const defEl = blockByKey.get(defKey);
      if (!defEl) continue;
      if (
        !hadMeasuring &&
        !toggledMeasuring &&
        defEl.getAttribute('data-editor-page-placed-insertion') === 'true'
      ) {
        editable.setAttribute('data-editor-pagination-measuring', 'true');
        toggledMeasuring = true;
      }
      const h = defEl.getBoundingClientRect().height / zoom;
      if (h > 0) {
        defHeights.set(defKey, h);
      }
    }
  } finally {
    if (toggledMeasuring) {
      editable.removeAttribute('data-editor-pagination-measuring');
    }
  }
}

export function syncPlacedInsertionAttrs(
  hidePlacedInsertions: boolean,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  placedInsertions: ReadonlyMap<string, number> | undefined
): void {
  for (const [elKey, el] of blockByKey) {
    const shouldHide =
      hidePlacedInsertions && Boolean(placedInsertions?.has(elKey));
    if (shouldHide) {
      if (el.getAttribute('data-editor-page-placed-insertion') !== 'true') {
        el.setAttribute('data-editor-page-placed-insertion', 'true');
      }
    } else if (el.hasAttribute('data-editor-page-placed-insertion')) {
      el.removeAttribute('data-editor-page-placed-insertion');
    }
  }
}
