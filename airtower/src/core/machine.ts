/** Carvera Air facts. Sources: Makera's product page, and the default Air configuration in Makera's firmware. */
export const AIR = {
  name: 'Makera Carvera Air',
  work: { x: 300, y: 200, z: 130 },
  /** Machine coordinates run negative from the home corner. */
  min: { x: -302, y: -212, z: -121 }, max: { x: 0, y: 0, z: 0 },
  maxRpm: 13000, minRpm: 1000, spindleWatts: 200,
  rapid: 3000, maxFeedXY: 3000, maxFeedZ: 2000, accel: 150, junctionDeviation: 0.01,
  spinUp: 3,
  collets: [3.175, 3, 4, 6, 6.35],
  clearanceZ: -3,
};
