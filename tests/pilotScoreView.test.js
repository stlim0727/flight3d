import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatPilotScoreData, scoreBannerMarkup, scoreOverlayMarkup, koreanReason } from '../src/ui/pilotScoreView.js';

test('koreanReason translates known internal reasons and preserves unknown strings', () => {
  assert.equal(koreanReason('completed'), '완주');
  assert.equal(koreanReason('crash'), '지형 충돌');
  assert.equal(koreanReason('clearance-floor'), '최저 고도 위반 (20m 미만)');
  assert.equal(koreanReason('timeout'), '시간 초과');
  assert.equal(koreanReason('custom-error'), 'custom-error');
});

test('formatPilotScoreData handles valley slalom success with large altitude score', () => {
  const record = {
    pilotKind: 'ai',
    status: 'succeeded',
    reason: 'completed',
    tick: 5580, // 46.5 seconds at 120 Hz
    manifest: { type: 'valley', physicsHz: 120 },
    result: {
      metrics: {
        altitudeCostM: 279.218,
        completedGates: 6,
        totalGates: 6,
        medianAglM: 290.4,
        minAglM: 120.1,
        maxAglM: 412.8,
        meanExcessM: 260.1,
        meanIasKnots: 278.4,
        maxIasKnots: 285.1,
      },
    },
  };

  const data = formatPilotScoreData(record, 'F-16 루클라 계곡 저공');
  assert.equal(data.isSucceeded, true);
  assert.equal(data.hasAltitudeScore, true);
  assert.equal(data.mainValue, '279.22');
  assert.equal(data.mainUnit, 'm');
  assert.equal(data.durationText, '46.5초');
  assert.match(data.badgeText, /AI.*완주/);
  assert.equal(data.stats.some(s => s.label === '조종 구분' && s.value === 'AI 파일럿'), true);
  assert.equal(data.stats.some(s => s.label === '완주 시간' && s.value === '46.5초'), true);
  assert.equal(data.stats.some(s => s.label === '평균 속도' && s.value === '278 KT'), true);
  assert.equal(data.stats.some(s => s.label === '최고 속도' && s.value === '285 KT'), true);
  assert.equal(data.stats.some(s => s.label === '경유지' && s.value === '6 / 6 완주'), true);
  assert.equal(data.stats.some(s => s.label === '중위 고도' && s.value === '290 m'), true);

  const banner = scoreBannerMarkup(data);
  assert.match(banner, /score-banner-val.*279\.22.*<span class="score-banner-unit">m<\/span>/);
  assert.match(banner, /data-banner-retry/);

  const overlay = scoreOverlayMarkup(data);
  assert.match(overlay, /modal-score-value.*279\.22.*<span class="modal-score-unit">m<\/span>/);
  assert.match(overlay, /data-score-retry/);
  assert.match(overlay, /data-score-close/);
});

test('formatPilotScoreData handles human control valley slalom success with prominent score', () => {
  const record = {
    pilotKind: 'human',
    status: 'succeeded',
    reason: 'completed',
    tick: 6000, // 50.0 seconds
    manifest: { type: 'valley', physicsHz: 120 },
    result: {
      metrics: {
        finalScore: 16420,
        altitudeCostM: 215.42,
        completedGates: 6,
        totalGates: 6,
        medianAglM: 255.0,
        minAglM: 75.0,
        maxAglM: 380.0,
        meanExcessM: 190.0,
        meanIasKnots: 345.2,
      },
    },
  };

  const data = formatPilotScoreData(record, 'F-16 루클라 계곡 저공');
  assert.equal(data.isSucceeded, true);
  assert.equal(data.isHuman, true);
  assert.equal(data.hasScore, true);
  assert.equal(data.mainValue, '16,420');
  assert.equal(data.mainUnit, '점');
  assert.match(data.badgeText, /사람 조종.*완주/);
  assert.equal(data.stats.some(s => s.label === '조종 구분' && s.value === '사람 (직접 조종)'), true);
  assert.equal(data.stats.some(s => s.label === '평균 속도' && s.value === '345 KT'), true);

  const overlay = scoreOverlayMarkup(data);
  assert.match(overlay, /사람 직접 조종/);
  assert.match(overlay, /modal-score-value.*16,420.*<span class="modal-score-unit">점<\/span>/);
  assert.match(overlay, /modal-callsign-box/);
  assert.match(overlay, /data-score-callsign/);
  assert.match(overlay, /data-save-callsign/);
});

test('formatPilotScoreData handles human control valley crash failure', () => {
  const record = {
    pilotKind: 'human',
    status: 'failed',
    reason: 'crash',
    tick: 1800, // 15.0 seconds
    manifest: { type: 'valley', physicsHz: 120 },
    result: {
      metrics: {
        altitudeCostM: null,
        completedGates: 3,
        totalGates: 6,
        progressM: 2400,
      },
    },
  };

  const data = formatPilotScoreData(record, 'F-16 루클라 계곡 저공');
  assert.equal(data.isFailed, true);
  assert.equal(data.isHuman, true);
  assert.match(data.badgeText, /사람 조종.*실패/);
  assert.equal(data.mainValue, '지형 충돌');
  assert.equal(data.stats.some(s => s.label === '조종 구분' && s.value === '사람 (직접 조종)'), true);

  const overlay = scoreOverlayMarkup(data);
  assert.match(overlay, /사람 직접 조종/);
  assert.match(overlay, /is-failed/);
  assert.match(overlay, /지형 충돌/);
});

test('formatPilotScoreData handles valley failure with reason and progress', () => {
  const record = {
    status: 'failed',
    reason: 'crash',
    tick: 1440, // 12 seconds
    manifest: { type: 'valley', physicsHz: 120 },
    result: {
      metrics: {
        altitudeCostM: null,
        completedGates: 2,
        totalGates: 6,
        progressM: 1850,
      },
    },
  };

  const data = formatPilotScoreData(record, 'F-16 루클라 계곡 저공');
  assert.equal(data.isFailed, true);
  assert.equal(data.hasAltitudeScore, false);
  assert.equal(data.mainValue, '지형 충돌');
  assert.equal(data.mainUnit, '');
  assert.match(data.badgeText, /미션 실패/);
  assert.equal(data.stats.some(s => s.label === '통과 경유지' && s.value === '2 / 6'), true);
  assert.equal(data.stats.some(s => s.label === '진행 거리' && s.value === '1,850 m'), true);

  const overlay = scoreOverlayMarkup(data);
  assert.match(overlay, /is-failed/);
  assert.match(overlay, /지형 충돌/);
});

test('formatPilotScoreData handles takeoff success', () => {
  const record = {
    status: 'succeeded',
    reason: 'completed',
    tick: 2160, // 18 seconds
    manifest: { type: 'takeoff', physicsHz: 120 },
    result: {
      metrics: {
        liftoffIasKnots: 145.2,
        centerlineRmsM: 1.4,
      },
    },
  };

  const data = formatPilotScoreData(record, '이륙');
  assert.equal(data.isSucceeded, true);
  assert.equal(data.stats.some(s => s.label === '이륙 속도' && s.value === '145 KT'), true);
  assert.equal(data.stats.some(s => s.label === '중심선 오차' && s.value === '1.4 m'), true);
});

test('scoreOverlayMarkup includes clear retry, pilot mode choice, and return-to-lobby actions', () => {
  const record = {
    pilotKind: 'human',
    status: 'failed',
    reason: 'crash',
    tick: 1200,
    manifest: { type: 'valley', physicsHz: 120 },
    result: { metrics: { completedGates: 2, totalGates: 6 } },
  };
  const data = formatPilotScoreData(record, '계곡 저공');
  const overlay = scoreOverlayMarkup(data);
  assert.match(overlay, /btn-score-lobby/);
  assert.match(overlay, /score-back-glyph/);
  assert.match(overlay, /↩/);
  assert.match(overlay, /btn-modal-close/);
  assert.match(overlay, /aria-label="닫기"/);
  assert.match(overlay, /data-score-mode="human"/);
  assert.match(overlay, /data-score-mode="ai"/);
  assert.match(overlay, /data-score-retry/);
  assert.match(overlay, /data-score-close/);
  assert.match(overlay, /data-score-report/);
  assert.match(overlay, /메인 메뉴/);
});

test('a successful AI valley flight offers no callsign input, a human one does', () => {
  const base = {
    status: 'succeeded',
    reason: 'completed',
    tick: 4800,
    manifest: { type: 'valley-slalom', physicsHz: 120 },
    result: { metrics: { finalScore: 12000, completedGates: 6, totalGates: 6 } },
  };
  const ai = scoreOverlayMarkup(formatPilotScoreData({ ...base, pilotKind: 'ai' }, '계곡 슬라롬'));
  assert.doesNotMatch(ai, /modal-callsign-box/);
  assert.doesNotMatch(ai, /data-save-callsign/);
  const human = scoreOverlayMarkup(formatPilotScoreData({ ...base, pilotKind: 'human' }, '계곡 슬라롬'));
  assert.match(human, /modal-callsign-box/);
});

test('mission result offers Continue flight only for a flyable aircraft', () => {
  const record = {
    pilotKind: 'ai', status: 'succeeded', reason: 'completed', tick: 1200,
    manifest: { type: 'landing', physicsHz: 120 }, result: { metrics: {} },
  };
  const data = formatPilotScoreData(record, 'CV-6 항모 착함');
  assert.match(scoreOverlayMarkup(data), /data-score-continue/);
  assert.match(scoreOverlayMarkup(data), /비행 계속하기/);
  assert.doesNotMatch(scoreOverlayMarkup({ ...data, canContinue: false }), /data-score-continue/);
  const panel = readFileSync(resolve('src/ui/PilotArenaPanel.js'), 'utf8');
  assert.match(panel, /\[data-score-continue\]/);
  assert.match(panel, /sim\.gameFlow\?\.enterFlight\(\)/);
  assert.match(panel, /sim\.beginFlightRecording\?\.\(\)/);
  assert.match(panel, /canContinue: !valley && !sim\.isCrashed && !sim\.waterDitching\?\.submerged/);
  assert.match(panel, /manifest\?\.type === 'valley'/);
  assert.match(panel, /canContinue: !valley && !sim\.isCrashed/);
});
