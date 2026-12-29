'use strict';
const QUERY = '{__name__=~"drift_level|drift_retrainings_total"}';

function readHistory(result) {
  const series = {};
  for (const { metric, values } of result) {
    const points = series[metric.outcome || 'level'] ||= [];
    for (const [time, value] of values) points.push([time, Number(value)]);
  }
  for (const points of Object.values(series)) points.sort((a, b) => a[0] - b[0]);
  const events = ['promoted', 'rejected'].flatMap(kind => (series[kind] || [])
    .filter(([, value], i, all) => i > 0 && value > all[i - 1][1]).map(([time]) => ({ time, kind })));
  return { level: (series.level || []).filter(p => p[1] > 0), events: events.sort((a, b) => a.time - b.time) };
}

module.exports = { QUERY, readHistory };
