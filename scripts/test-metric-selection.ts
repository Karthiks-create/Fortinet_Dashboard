import './no-local-data';
import { reconcileMetricSelection } from '../lib/metric-selection';

const fiveMetricReport = ['keywords', 'top3', 'top10', 'page1', 'page2'];
const fourMetricReport = ['organic-keywords', 'organic-traffic', 'semrush-rank', 'average-position'];
const switched = reconcileMetricSelection(fourMetricReport, 'page2', ['page1', 'page2']);
if (switched.selectedId !== null || switched.hiddenIds.length !== 0) throw new Error('Invalid selected/hidden metric IDs were not reconciled.');
const preserved = reconcileMetricSelection(fourMetricReport, 'semrush-rank', ['semrush-rank', 'missing']);
if (preserved.selectedId !== 'semrush-rank' || preserved.hiddenIds.join(',') !== 'semrush-rank') throw new Error('Valid metric state was not preserved.');
const empty = reconcileMetricSelection([], 'anything', ['anything']);
if (empty.selectedId !== null || empty.hiddenIds.length !== 0) throw new Error('Empty report state was not safely reconciled.');
console.log(JSON.stringify({ passed: true, reportSwitch: switched, preserved, empty }));
