import summary from '../../../public/bench/benchmark.json';
import { peers } from './peers';
import { benchmarkSchema } from './schema';

const report = { ...benchmarkSchema.parse(summary), peers };

export function getBenchmark() {
  return report;
}
