/** Set once on SIGTERM: the process still answers, but says it is leaving and starts nothing new. */
let draining = false;

export const isDraining = (): boolean => draining;
export const startDraining = (): void => {
    draining = true;
};
