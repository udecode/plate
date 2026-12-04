export const assertCalibration = (
  name: string,
  expectedLawId: string,
  runCorrupted: () => void
) => {
  let caught: unknown = null;
  try {
    runCorrupted();
  } catch (error) {
    caught = error;
  }
  if (!caught) {
    throw new Error(
      `Calibration "${name}" failed: corrupted observation was accepted (expected law "${expectedLawId}").`
    );
  }
  const message =
    caught instanceof Error
      ? caught.message
      : typeof caught === 'string'
        ? caught
        : (JSON.stringify(caught) ?? '');
  if (expectedLawId && !message.includes(expectedLawId)) {
    throw new Error(
      `Calibration "${name}" rejected with wrong failure: expected "${expectedLawId}", got "${message.slice(0, 160)}".`
    );
  }
};

export const assertReached = (name: string, reached: boolean, detail = '') => {
  if (!reached) {
    throw new Error(
      `Reach check "${name}" failed: history never entered target boundary state${detail ? ` (${detail})` : ''}.`
    );
  }
};
