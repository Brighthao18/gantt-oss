import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../../export-enhanced.js', import.meta.url), 'utf8');
const context = vm.createContext({});
vm.runInContext(`${source}\nglobalThis.exporter = EnhancedExport;`, context);
// Every character is 10px wide in this measuring stub.
const ctx = { measureText: text => ({ width: [...text].length * 10 }) };

test('export notes wrap by character and keep manual line breaks', () => {
    assert.deepEqual([...context.exporter.wrapText(ctx, '第一行内容较长\n第二行', 30)], ['第一行', '内容较', '长', '第二行']);
    assert.deepEqual([...context.exporter.wrapText(ctx, 'ab', 30)], ['ab']);
});

test('long task names are shortened with an ellipsis to fit the name column', () => {
    const { exporter } = context;
    assert.equal(exporter.fitText(ctx, '短名称', 100), '短名称');
    assert.equal(exporter.fitText(ctx, '一二三四五六七八九十', 60), '一二三四五…');
    assert.equal(exporter.fitText(ctx, '一二三', 5), '…');
});

test('export dates are read as local calendar days, and invalid dates are rejected', () => {
    const { exporter } = context;
    const day = exporter.parseDay('2026-03-01');
    assert.equal(exporter.parseDay('2026-03-01T23:30') - day, 0);
    assert.equal(exporter.parseDay('2026-03-02T00:10') - day, 1);
    // A leap day sits between 28 February and 1 March.
    assert.equal(exporter.parseDay('2028-03-01') - exporter.parseDay('2028-02-28'), 2);
    assert.equal(exporter.parseDay('not a date'), null);
    assert.equal(exporter.parseDay(''), null);
    assert.equal(exporter.formatDay(day), '2026/3/1');
});

test('the canvas is drawn at 2x when it fits and steps down for very tall exports', () => {
    const { exporter } = context;
    assert.equal(exporter.planCanvas(1123, 794).scale, 2);
    assert.equal(exporter.planCanvas(1123, 5000).scale, 1.5);
    assert.equal(exporter.planCanvas(1123, 12000).scale, 1);
    assert.equal(exporter.planCanvas(1123, 20000), null);
});

test('the time scale switches from days to weeks to months as the range grows', () => {
    const { exporter } = context;
    const start = exporter.parseDay('2026-11-28');

    const days = exporter.planTicks(start, start + 13, 20);
    assert.equal(days.mode, 'day');
    assert.equal(days.ticks.length, 14);
    assert.equal(days.ticks.map(tick => tick.label).join(','), '28,29,30,1,2,3,4,5,6,7,8,9,10,11');
    // 28 and 29 November 2026 are a Saturday and a Sunday.
    assert.equal(days.ticks.filter(tick => tick.weekend).map(tick => tick.label).join(','), '28,29,5,6');
    assert.equal(days.groups.map(group => group.label).join(','), '2026年11月,2026年12月');

    const weeks = exporter.planTicks(start, start + 69, 8);
    assert.equal(weeks.mode, 'week');
    // The first partial week (Sat–Sun) is too narrow for a label; the rest start on Mondays.
    assert.equal(weeks.ticks[0].label, '');
    assert.equal(weeks.ticks[0].span, 2);
    assert.equal(weeks.ticks.slice(1, 4).map(tick => tick.label).join(','), '11/30,12/7,12/14');
    assert.equal(weeks.ticks.reduce((sum, tick) => sum + tick.span, 0), 70);

    const yearStart = exporter.parseDay('2026-07-03');
    const yearEnd = exporter.parseDay('2027-07-03');
    const months = exporter.planTicks(yearStart, yearEnd, 2);
    assert.equal(months.mode, 'month');
    assert.equal(months.ticks.length, 13);
    assert.equal(months.ticks[0].label, '7月');
    assert.equal(months.ticks[1].label, '8月');
    // The trailing three days of July 2027 are too narrow for a label.
    assert.equal(months.ticks[12].label, '');
    assert.equal(months.ticks.reduce((sum, tick) => sum + tick.span, 0), yearEnd - yearStart + 1);
    assert.equal(months.groups.map(group => group.label).join(','), '2026年,2027年');
});

test('unexpected colour values fall back to the default bar colour', () => {
    const { exporter } = context;
    assert.equal(exporter.safeColor('#10b981'), '#10b981');
    assert.notEqual(exporter.safeColor('url(https://example.com/x)'), 'url(https://example.com/x)');
    assert.notEqual(exporter.safeColor(undefined), undefined);
});
