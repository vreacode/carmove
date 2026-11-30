/** 预览只保留近期、有限范围的真实点，不累积 SLAM 地图。 */
export function toPreviewPositions(points: readonly number[], budget = 3000, maxRange = 12): Float32Array {
  const limit = Math.max(1, Math.floor(budget));
  const count = Math.floor(points.length / 3);
  const stride = Math.max(1, Math.ceil(count / limit));
  const values: number[] = [];
  for (let index = 0; index < count; index += stride) {
    const [x, y, z] = points.slice(index * 3, index * 3 + 3);
    if (![x, y, z].every(Number.isFinite)) continue;
    const range2 = x * x + y * y + z * z;
    if (range2 < .15 * .15 || range2 > maxRange * maxRange) continue;
    // ROS 前、左、上 → Three.js 后轴取负、右轴取负、上轴。
    values.push(-y, z, -x);
  }
  return new Float32Array(values);
}

export function isCloudFresh(frame: { lidar_online: boolean; points: readonly number[] } | null,
  receivedAt: number, now: number): boolean {
  return !!frame?.lidar_online && frame.points.length >= 3 && now - receivedAt < 1500;
}
