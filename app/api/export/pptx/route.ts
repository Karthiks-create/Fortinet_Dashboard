import { NextResponse } from 'next/server';
import PptxGenJS from 'pptxgenjs';
import { validateSpec } from '@/lib/deck-spec';
import { liveDeck } from '@/lib/live-deck';
import { METRIC_BY_KEY } from '@/lib/metrics';
import { formatValue } from '@/lib/format';
import { formatPeriodLabel } from '@/lib/periods';
import { CHART_HEX } from '@/components/slides/types';
import { requireAuth } from '@/lib/require-auth';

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
    const deck = await liveDeck(validateSpec(body.spec));

    const pptx = new PptxGenJS();
    pptx.layout = 'LAYOUT_16x9'; // 10 x 5.625 in
    pptx.author = 'SEO Intelligence';
    pptx.title = deck.title;

    // ---- Title slide ----
    const cover = pptx.addSlide();
    cover.background = { color: 'F4F2EE' };
    cover.addText(deck.rangeLabel.toUpperCase(), {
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

    for (const slide of deck.slides) {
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
            if (total.pctChange !== null) {
              const good = def.higherIsBetter ? total.pctChange >= 0 : total.pctChange <= 0;
              s.addText(
                `${total.pctChange >= 0 ? '▲' : '▼'} ${Math.abs(total.pctChange).toFixed(1)}%`,
                { x: x + 0.14, y: y + 0.98, w: 1.82, h: 0.26, fontSize: 10, bold: true, color: good ? UP : DOWN }
              );
            }
            if (total.previous !== null) {
              s.addText(`Prev: ${formatValue(total.previous, def.unit)}`, {
                x: x + 0.14, y: y + 1.22, w: 1.82, h: 0.22,
                fontSize: 8, color: MUTED, fontFace: 'Consolas',
              });
            }
          });
          break;
        }

        case 'trend_chart': {
          const labels = slide.series.map((p) => formatPeriodLabel(String(p.period), deck.granularity));
          const chartData = slide.metrics.map((key, i) => ({
            name: METRIC_BY_KEY[key]?.label ?? key,
            labels,
            values: slide.series.map((p) => {
              const v = p[key];
              return typeof v === 'number' ? v : 0;
            }),
            color: CHART_HEX[i % CHART_HEX.length],
          }));

          const type =
            slide.chart === 'bar' ? pptx.ChartType.bar
              : slide.chart === 'area' ? pptx.ChartType.area
              : pptx.ChartType.line;

          s.addChart(type, chartData, {
            x: 0.5, y: top, w: 9, h: 3.9,
            showLegend: slide.metrics.length > 1,
            legendPos: 'b',
            legendFontSize: 9,
            chartColors: chartData.map((d) => d.color),
            lineSize: 2,
            lineSmooth: true,
            lineDataSymbol: 'none',
            catAxisLabelFontSize: 9,
            valAxisLabelFontSize: 9,
            catAxisLabelColor: MUTED,
            valAxisLabelColor: MUTED,
            valGridLine: { color: LINE, size: 1 },
            catGridLine: { style: 'none' },
            border: { pt: 0, color: 'FFFFFF' },
          });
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

    const buffer = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;

    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'content-disposition': `attachment; filename="${deck.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pptx"`,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/export/pptx]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
