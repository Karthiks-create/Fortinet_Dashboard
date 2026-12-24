import { NextResponse } from 'next/server';
import PptxGenJS from 'pptxgenjs';
import { validateSpec } from '@/lib/deck-spec';
import { pptxLiveDeck } from '@/lib/pptx-live-deck';
import { METRIC_BY_KEY } from '@/lib/metrics';
import { describeChange, formatValue } from '@/lib/format';
import { planChartPanels } from '@/lib/chart-plan';
import { formatPeriodLabel } from '@/lib/periods';
import { CHART_HEX } from '@/components/slides/types';
import { internalErrorResponse } from '@/lib/api-errors';
import { requireAuth } from '@/lib/require-auth';
import { getSessionOwner } from '@/lib/auth';
import { loadContext } from '@/lib/ai-context-store';
import { loadSharedContext } from '@/lib/shared-answers';
import { streamBytes } from '@/lib/stream-response';
import { formatDatasetCell } from '@/lib/dataset-layout';
import type { ResolvedDeck, ResolvedSlide } from '@/lib/report-types';
import path from 'node:path';
import { existsSync } from 'node:fs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const INK = '12161C';
const MUTED = '5D6670';
const LINE = 'E4E6E9';
const UP = '1A8F68';
const DOWN = 'D6453D';

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  try {
    const body = await req.json();
    // An Ask AI answer exports exactly what the user saw (stored, owner-bound); dashboards re-resolve their spec.
    let deck: ResolvedDeck;
    if (typeof body.contextId === 'string') {
      await loadSharedContext(body.contextId, await getSessionOwner(), { datasets: false });
      const context = loadContext(body.contextId, (await getSessionOwner()) ?? '');
      if (!context?.deck) return NextResponse.json({ error: 'This report has expired. Ask the question again to export it.' }, { status: 404 });
      deck = context.deck;
    } else deck = await pptxLiveDeck(validateSpec(body.spec));
    const ai = Boolean(deck.layout);
    const logo = path.join(process.cwd(), 'public', 'leadwalnut.png');
    const ordered: ResolvedSlide[] = (ai && deck.layout ? [...deck.layout.primary, ...deck.layout.sections.flatMap(item => item.slides)].map(index => deck.slides[index]).filter(Boolean) : deck.slides).filter(slide => slide.type !== 'insights' || slide.insights.length > 0);

    const pptx = new PptxGenJS();
    pptx.layout = 'LAYOUT_16x9'; // 10 x 5.625 in
    pptx.author = 'LeadWalnut';
    pptx.title = deck.title;

    // ---- Title slide ----
    const cover = pptx.addSlide();
    cover.background = { color: 'F4F2EE' };
    if (existsSync(logo)) cover.addImage({ path: logo, x: 0.6, y: 0.55, w: 1.75, h: 0.36 });
    cover.addText((ai && deck.context ? `${deck.context.client} · ${deck.context.sources.join(' · ')} · ${deck.rangeLabel}` : deck.rangeLabel).toUpperCase(), {
      x: 0.6, y: 1.9, w: 8.8, h: 0.3,
      fontSize: 11, color: MUTED, charSpacing: 1.4, fontFace: 'Consolas',
    });
    cover.addText(deck.title, {
      x: 0.6, y: 2.25, w: 8.8, h: 0.9,
      fontSize: 34, bold: true, color: INK,
    });
    if (deck.subtitle) {
      cover.addText(deck.subtitle, {
        x: 0.6, y: 3.15, w: 8.8, h: 0.6, fontSize: 14, color: MUTED,
      });
    }

    if (ai) {
      // Answer, then key findings: the same text as on screen.
      const answer = pptx.addSlide();
      answer.addText('Answer', { x: 0.5, y: 0.35, w: 9, h: 0.5, fontSize: 22, bold: true, color: INK });
      const plain = (text: string) => text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1');
      const parts = [{ text: plain(deck.answer ?? ''), options: { fontSize: 14, color: INK, breakLine: true, paraSpaceAfter: 10 } }];
      if (deck.findings?.length) parts.push({ text: 'Insights', options: { fontSize: 12, color: MUTED, breakLine: true, paraSpaceAfter: 4 } }, ...deck.findings.map(item => ({ text: plain(item), options: { fontSize: 12, color: INK, bullet: true, breakLine: true } as never })));
      answer.addText(parts as never, { x: 0.5, y: 1.0, w: 9, h: 4.1, valign: 'top' });
      if (deck.context?.filters.length) answer.addText(deck.context.filters.join(' · '), { x: 0.5, y: 5.05, w: 9, h: 0.22, fontSize: 8, color: MUTED });
    }

    for (const slide of ordered) {
      const s = pptx.addSlide();
      s.addText(slide.title, {
        x: 0.5, y: 0.35, w: 9, h: 0.5, fontSize: 22, bold: true, color: INK,
      });
      if (slide.subtitle) {
        s.addText(slide.subtitle, {
          x: 0.5, y: 0.85, w: 9, h: 0.3, fontSize: 11, color: MUTED,
        });
      }
      const top = slide.subtitle ? 1.25 : 1.05;

      switch (slide.type) {
        case 'insights': {
          slide.insights.forEach((insight, i) => {
            const colour = insight.tone === 'positive' ? UP : insight.tone === 'negative' ? DOWN : '2F6DF0';
            s.addShape(pptx.ShapeType.roundRect, {
              x: 0.5, y: top + i * 0.95, w: 9, h: 0.82,
              fill: { color: 'FFFFFF' }, line: { color: LINE, width: 1 }, rectRadius: 0.08,
            });
            s.addText(insight.label, {
              x: 0.7, y: top + i * 0.95 + 0.08, w: 8.6, h: 0.26,
              fontSize: 10, bold: true, color: colour, fontFace: 'Consolas',
            });
            s.addText(insight.body, {
              x: 0.7, y: top + i * 0.95 + 0.34, w: 8.6, h: 0.42,
              fontSize: 12, color: INK,
            });
          });
          break;
        }

        case 'kpi_tiles':
        case 'compare_bars': {
          const cols = 4;
          slide.totals.slice(0, 8).forEach((total, i) => {
            const def = METRIC_BY_KEY[total.key];
            if (!def) return;
            const col = i % cols;
            const row = Math.floor(i / cols);
            const x = 0.5 + col * 2.28;
            const y = top + row * 1.75;

            s.addShape(pptx.ShapeType.roundRect, {
              x, y, w: 2.1, h: 1.55,
              fill: { color: 'FFFFFF' }, line: { color: LINE, width: 1 }, rectRadius: 0.08,
            });
            s.addText(def.label.toUpperCase(), {
              x: x + 0.14, y: y + 0.12, w: 1.82, h: 0.4,
              fontSize: 8, color: MUTED, charSpacing: 0.8, fontFace: 'Consolas',
            });
            s.addText(formatValue(total.current, def.unit), {
              x: x + 0.14, y: y + 0.52, w: 1.82, h: 0.45,
              fontSize: 20, bold: true, color: INK,
            });
            const change = describeChange(def.unit, def.higherIsBetter, total.current, total.previous);
            if (change) {
              s.addText(change.text, { x: x + 0.14, y: y + 0.98, w: 1.82, h: 0.26, fontSize: 10, bold: true, color: change.good === null ? MUTED : change.good ? UP : DOWN });
            }
            if (total.previous !== null) {
              s.addText(`Prev: ${formatValue(total.previous, def.unit)}${def.unit === 'position' ? ' · lower is better' : ''}`, {
                x: x + 0.14, y: y + 1.22, w: 1.82, h: 0.22,
                fontSize: 8, color: MUTED, fontFace: 'Consolas',
              });
            }
          });
          break;
        }

        case 'trend_chart': {
          // One chart per metric (own axis); normalized mode is labelled as such.
          const labels = slide.series.map((p) => (typeof p.label === 'string' ? p.label : formatPeriodLabel(String(p.period), deck.granularity)));
          const plan = planChartPanels(slide.metrics, slide.series, slide.indexed);
          const type = slide.chart === 'bar' ? pptx.ChartType.bar : slide.chart === 'area' ? pptx.ChartType.area : pptx.ChartType.line;
          const valuesFor = (key: string) => {
            const raw = slide.series.map((p) => (typeof p[key] === 'number' ? (p[key] as number) : 0));
            if (plan.mode !== 'normalized') return raw;
            const base = raw.find((v) => v !== 0) ?? 1;
            return raw.map((v) => ((v - base) / base) * 100);
          };
          const panels = plan.panels;
          const cols = panels.length > 1 ? 2 : 1;
          const rows = Math.ceil(panels.length / cols);
          const areaTop = top + 0.25;
          const cellW = (9 - (cols - 1) * 0.2) / cols;
          const cellH = (4.1 - (rows - 1) * 0.15) / rows;
          s.addText(plan.note, { x: 0.5, y: top - 0.02, w: 9, h: 0.24, fontSize: 9, color: plan.mode === 'normalized' ? DOWN : MUTED, italic: plan.mode === 'normalized' });
          panels.forEach((panel, index) => {
            const x = 0.5 + (index % cols) * (cellW + 0.2);
            const y = areaTop + Math.floor(index / cols) * (cellH + 0.15);
            const data = panel.metrics.map((key, i) => ({ name: METRIC_BY_KEY[key]?.label ?? key, labels, values: valuesFor(key), color: CHART_HEX[(plan.mode === 'normalized' ? i : index) % CHART_HEX.length] }));
            s.addChart(type, data, {
              x, y, w: cellW, h: cellH,
              showTitle: true, title: `${panel.title}${panel.reversed ? ' (lower is better, axis inverted)' : ''}`, titleFontSize: 9, titleColor: INK,
              showLegend: data.length > 1, legendPos: 'b', legendFontSize: 8,
              chartColors: data.map((d) => d.color),
              lineSize: 2, lineSmooth: false, lineDataSymbol: labels.length <= 16 ? 'circle' : 'none', lineDataSymbolSize: 4,
              catAxisLabelFontSize: 7, valAxisLabelFontSize: 7, catAxisLabelColor: MUTED, valAxisLabelColor: MUTED,
              // pptxgenjs writes this verbatim into <c:orientation>; its types only list minMax.
              valAxisOrientation: (panel.reversed ? 'maxMin' : 'minMax') as 'minMax',
              ...(panel.zeroBaseline ? { valAxisMinVal: 0 } : {}),
              valAxisLabelFormatCode: panel.unit === 'percent' ? '0.00"%"' : panel.unit === 'position' ? '0.0' : '#,##0',
              valGridLine: { color: LINE, size: 1 }, catGridLine: { style: 'none' }, border: { pt: 0, color: 'FFFFFF' },
            });
          });
          break;
        }

        case 'data_table': {
          const columns = slide.columns.slice(0, 7);
          const head = [columns.map(column => ({ text: column.label, options: { bold: true, color: MUTED, fontSize: 9, align: (column.type === 'text' && column.align !== 'right' ? 'left' : 'right') as 'left' | 'right' } }))];
          const shown = slide.rows.slice(0, 12);
          const rows = shown.map(row => columns.map(column => ({ text: formatDatasetCell(row[column.key] ?? null, column), options: { fontSize: 9, color: INK, bold: Boolean(column.highlight), align: (column.type === 'text' && column.align !== 'right' ? 'left' : 'right') as 'left' | 'right' } })));
          const wide = columns.findIndex(column => column.width === 'wide' || column.width === 'label');
          const narrow: number[] = columns.map(column => column.width === 'narrow' || column.width === 'rank' ? 0.45 : 0);
          const rest = 9 - narrow.reduce((a, b) => a + b, 0);
          const share = columns.map((column, index) => narrow[index] || (index === wide ? rest * 0.4 : (rest * (wide >= 0 ? 0.6 : 1)) / Math.max(1, columns.filter((c, i) => !narrow[i] && i !== wide).length)));
          s.addTable([...head, ...rows], { x: 0.5, y: top, w: 9, colW: share, border: { type: 'solid', color: LINE, pt: 1 }, fontFace: 'Arial' });
          const more = slide.totalRows > shown.length ? `Showing ${shown.length} of ${slide.totalRows} rows; the CSV download contains all rows. ` : '';
          if (more || slide.note) s.addText(`${more}${slide.note ?? ''}`, { x: 0.5, y: 4.95, w: 9, h: 0.28, fontSize: 8, color: MUTED });
          break;
        }

        case 'share_chart': {
          const rows = slide.rows.slice(0, 15);
          const type = slide.chart === 'bar' ? pptx.ChartType.bar : slide.chart === 'donut' ? pptx.ChartType.doughnut : pptx.ChartType.pie;
          s.addChart(type, [{ name: slide.valueLabel, labels: rows.map(row => row.label.length > 40 ? `${row.label.slice(0, 39)}…` : row.label), values: rows.map(row => row.value) }], {
            x: 0.5, y: top, w: 9, h: 3.9, barDir: 'bar', chartColors: slide.chart === 'bar' ? [CHART_HEX[0]] : CHART_HEX.slice(0, rows.length),
            catAxisOrientation: 'maxMin' as 'minMax', catAxisLabelFontSize: 8, valAxisLabelFontSize: 8, catAxisLabelColor: MUTED, valAxisLabelColor: MUTED,
            valAxisLabelFormatCode: slide.unit === 'percent' ? '0.00"%"' : '#,##0', showValue: slide.chart === 'bar', dataLabelFontSize: 8, dataLabelFormatCode: slide.unit === 'percent' ? '0.00"%"' : '#,##0',
            showLegend: slide.chart !== 'bar', legendPos: 'r', legendFontSize: 9, showPercent: slide.chart !== 'bar', valGridLine: { color: LINE, size: 1 }, catGridLine: { style: 'none' },
          });
          if (slide.note) s.addText(slide.note, { x: 0.5, y: 4.95, w: 9, h: 0.28, fontSize: 8, color: MUTED });
          break;
        }

        case 'page_table': {
          const def = METRIC_BY_KEY[slide.metric];
          const head = [
            ['Page', formatPeriodLabel(slide.firstPeriod, deck.granularity), formatPeriodLabel(slide.lastPeriod, deck.granularity), 'Change', 'Change %'].map((t) => ({
              text: t,
              options: { bold: true, color: MUTED, fontSize: 9 },
            })),
          ];
          const rows = slide.rows.slice(0, 12).map((row) => {
            const colour = row.change < 0 ? DOWN : UP;
            return [
              { text: row.page, options: { fontSize: 8, color: INK } },
              { text: row.first.toLocaleString('en-US'), options: { fontSize: 9, align: 'right' as const } },
              { text: row.last.toLocaleString('en-US'), options: { fontSize: 9, align: 'right' as const } },
              { text: `${row.change > 0 ? '+' : ''}${row.change.toLocaleString('en-US')}`, options: { fontSize: 9, align: 'right' as const, color: colour, bold: true } },
              { text: row.changePct === null ? '—' : `${row.changePct > 0 ? '+' : ''}${row.changePct.toFixed(0)}%`, options: { fontSize: 9, align: 'right' as const, color: colour, bold: true } },
            ];
          });

          s.addTable([...head, ...rows], {
            x: 0.5, y: top, w: 9,
            colW: [4.2, 1.2, 1.2, 1.2, 1.2],
            border: { type: 'solid', color: LINE, pt: 1 },
            fontFace: 'Arial',
          });
          if (def) {
            s.addText(`${def.label} · top pages by ${slide.direction}`, {
              x: 0.5, y: 5.05, w: 9, h: 0.25, fontSize: 9, color: MUTED, fontFace: 'Consolas',
            });
          }
          break;
        }
      }

      s.addText(`${deck.title} · ${deck.rangeLabel}`, {
        x: 0.5, y: 5.25, w: 9, h: 0.25, fontSize: 8, color: MUTED, fontFace: 'Consolas',
      });
    }

    if (ai && (deck.recommendations?.length || deck.details?.length)) {
      const closing = pptx.addSlide();
      closing.addText(deck.recommendations?.length ? 'Recommendations' : 'Report details', { x: 0.5, y: 0.35, w: 9, h: 0.5, fontSize: 22, bold: true, color: INK });
      const items = deck.recommendations?.length ? deck.recommendations.map(text => ({ text: text.replace(/\*\*(.+?)\*\*/g, '$1'), options: { bullet: true, fontSize: 13, color: INK, breakLine: true, paraSpaceAfter: 6 } })) : [];
      const details = (deck.details ?? []).filter(item => ['Data source', 'Reporting period', 'Comparison period', 'Filters', 'Coverage'].includes(item.label)).map(item => ({ text: `${item.label}: ${item.value}`, options: { fontSize: 9, color: MUTED, breakLine: true, paraSpaceAfter: 3 } }));
      closing.addText([...items, ...details] as never, { x: 0.5, y: 1.0, w: 9, h: 4.2, valign: 'top' });
    }

    const buffer = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;

    return new NextResponse(streamBytes(new Uint8Array(buffer)), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'content-disposition': `attachment; filename="${deck.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pptx"`,
      },
    });
  } catch (err) {
    return internalErrorResponse('api/export/pptx', err, 'The presentation could not be created. Please try again.');
  }
}
