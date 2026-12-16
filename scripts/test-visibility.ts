import {
  isEverythingSelected,
  selectEverything,
  selectedDistributionCharts,
  selectedTimelineCharts,
  toggleVisibility,
  visibilityOptions,
  type VisibilityOption,
} from '../lib/visibility'

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

const all = selectEverything()
assert(all.length === visibilityOptions.length && isEverythingSelected(all), 'Everything should select every visualization')

const withoutTables = toggleVisibility(all, 'Tables')
assert(!isEverythingSelected(withoutTables) && !withoutTables.includes('Tables'), 'Removing one option should clear Everything')

const multi: VisibilityOption[] = ['KPI Cards', 'Line Charts', 'Tables']
assert(selectedTimelineCharts(multi).join('|') === 'Line Chart', 'Line chart selection should be mapped')
assert(selectedDistributionCharts(multi, true).length === 0, 'No distribution chart should be selected when no distribution type is selected')

const allKeywordCharts = selectedDistributionCharts(all, true)
assert(allKeywordCharts.join('|') === 'Horizontal Bar Chart|Vertical Bar Chart|Pie Chart|Doughnut Chart', 'Everything should expose each keyword distribution format')
assert(selectedDistributionCharts(all, false).length === 0, 'Distribution charts should not appear for non-keyword reports')
assert(toggleVisibility([], 'Insights').join('|') === 'Insights', 'An empty selection should support selecting one option')

console.log(JSON.stringify({
  passed: true,
  options: visibilityOptions,
  everything: all.length,
  keywordDistributionCharts: allKeywordCharts,
}))
