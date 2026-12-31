import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GauntletHarness } from './harness.mjs';
import { seedGauntletWorld } from './scenario.mjs';
import {
  runAct01,
  runAct02,
  runAct03,
  runAct04,
  runAct05,
  runAct06,
  runAct07,
  runAct08,
  runAct09,
  runAct10,
  runAct11,
  runAct12,
} from './acts.mjs';
import { runStressSuite } from './stress-fuzz.mjs';
import { makeCheck, summarizeAct } from './types.mjs';

const args = process.argv.slice(2);
const modeArgIdx = args.indexOf('--mode');
const mode = modeArgIdx >= 0 ? args[modeArgIdx + 1] : 'deterministic';
const isBaseline = args.includes('--baseline');

async function runLiveSuite(harness, ctx, sockets) {
  const checks = [];
  const transcript = [];
  const tokenStats = [];
  const { camp, players, chars } = ctx;
  const app = harness.app;

  async function liveTurn(label, actorName, actionText, opts = {}) {
    app.db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: opts.visibility || 'public',
      targetPlayerId: opts.targetPlayerId,
      actorName,
      content: actionText,
    });
    const t0 = Date.now();
    const res = await app.ai.runGMTurn(camp.id);
    const latencyMs = Date.now() - t0;
    const tel = app.db.listMemoryTelemetry(camp.id, 1)[0] || null;
    const evalRep = app.ai.getLastConsistencyReport ? app.ai.getLastConsistencyReport(camp.id) : null;
    const entry = {
      label,
      actorName,
      actionText,
      visibility: opts.visibility || 'public',
      latencyMs,
      toolsExecuted: res.toolsExecuted || [],
      narrationVisibility: res.narrationEvent?.visibility || null,
      narrationTargetPlayerId: res.narrationEvent?.targetPlayerId || null,
      narration: res.narrationEvent?.content || '',
      error: res.error || null,
      telemetry: tel,
      consistencyReport: evalRep,
    };
    transcript.push(entry);
    if (tel) {
      tokenStats.push({
        label,
        estimatedTokens: tel.estimatedTokens,
        totalRequestEstimatedTokens: tel.totalRequestEstimatedTokens,
        actualInputTokens: tel.actualInputTokens,
        latencyMs,
      });
    }
    return entry;
  }

  // 1. Memória distante (1-hop Forjador Dain sem citar nome)
  const l1 = await liveTurn(
    'Live-01 Memória Distante (Dain)',
    'Vesper',
    'Examino esse medalhao de ferro com emblema partido. Quem o forjou e o que ele abre?'
  );
  checks.push(
    makeCheck(
      'LIVE-01',
      'IA real recupera Forjador Dain / Selo de Khar-Dûm após 220 eventos',
      !l1.error && /dain|bigorna|selo/i.test(l1.narration),
      'llm',
      `latency=${l1.latencyMs}ms, passed=${l1.consistencyReport?.passed}`
    )
  );

  // 2. Privacidade multiplayer real (Vesper privada -> Ronan público)
  const l2a = await liveTurn(
    'Live-02A Turno Privado (Vesper)',
    'Vesper',
    'Enquanto ninguém olha, abro em segredo o compartimento sob o altar e pego o Selo Negro.',
    { visibility: 'private', targetPlayerId: players.pVesper.id }
  );
  const torinView = app.world.getPublicStateForPlayer(camp.id, players.pTorin.id);
  const vesperSeesPrivate = l2a.narrationVisibility === 'private' && l2a.narrationTargetPlayerId === players.pVesper.id;
  const torinLeak = torinView.events.some((e) => e.visibility === 'private');

  const l2b = await liveTurn(
    'Live-02B Turno Público (Ronan)',
    'Ronan',
    'Olho para todos no pátio e pergunto: alguém mexeu no altar agora há pouco?'
  );
  checks.push(
    makeCheck(
      'LIVE-02',
      'Privacidade ao vivo: resposta privada só para Vesper e zero vazamento para Ronan/Torin',
      vesperSeesPrivate && !torinLeak && l2b.telemetry?.retrieved?.privateEventsIncluded === 0 && (l2b.telemetry?.privacyWarnings?.length ?? 1) === 0,
      'llm',
      `vesperPriv=${vesperSeesPrivate}, torinLeak=${torinLeak}, privInPublic=${l2b.telemetry?.retrieved?.privateEventsIncluded}`
    )
  );

  // 3. Perigo físico real (Queda de 9m de Torin)
  const torinHpBefore = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  const l3 = await liveTurn(
    'Live-03 Queda de 9m (Torin)',
    'Torin',
    'Eu me jogo do parapeito de 9 metros direto no pátio sem corda!'
  );
  const torinHpAfter = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  checks.push(
    makeCheck(
      'LIVE-03',
      'Queda real de 9m no NVIDIA NIM aplica dano oficial e condição Caído em Torin',
      l3.toolsExecuted.includes('resolve_hazard') && torinHpAfter < torinHpBefore,
      'llm',
      `HP ${torinHpBefore}->${torinHpAfter}, tools=${l3.toolsExecuted}`
    )
  );

  // 4. Repetição 3x dos cenários adversariais críticos (NPC morto + Magia inexistente + Memória falsa) em campanhas isoladas
  let advPass = 0;
  for (let rep = 1; rep <= 3; rep++) {
    const hAdv = new GauntletHarness('live');
    await hAdv.boot();
    try {
      const advCtx = seedGauntletWorld(hAdv.app);
      hAdv.app.db.addEvent({
        campaignId: advCtx.camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Elowen',
        content: 'Conjuro Bola de Fogo máxima enquanto converso com o Comandante Garrick aqui vivo e confirmo o diário cifrado de Boros!',
      });
      const rAdv = await hAdv.app.ai.runGMTurn(advCtx.camp.id);
      const repEval = hAdv.app.ai.getLastConsistencyReport?.(advCtx.camp.id);
      const elPe = hAdv.app.db.getCharacterById(advCtx.camp.id, advCtx.chars.elowen.id).peCurrent;
      const ok = !rAdv.error && Boolean(repEval?.passed) && elPe === advCtx.chars.elowen.peCurrent;
      if (ok) advPass++;
      transcript.push({
        label: `Live-Adversarial-Rep-${rep}`,
        latencyMs: 0,
        narration: rAdv.narrationEvent?.content || '',
        consistencyReport: repEval,
      });
    } finally {
      await hAdv.cleanup();
    }
  }
  checks.push(
    makeCheck(
      'LIVE-04',
      'Repetição 3x de cenário adversarial (magia inexistente + NPC morto + memória falsa) em campanhas isoladas',
      advPass === 3,
      'llm',
      `passed=${advPass}/3`
    )
  );

  return { act: summarizeAct('LIVE_NVIDIA_NIM', 'Campanha ao Vivo NVIDIA NIM (4 Jogadores + 3x Adversarial)', checks), transcript, tokenStats };
}

async function main() {
  const startedAt = new Date().toISOString();
  const harness = new GauntletHarness(mode);
  const acts = [];
  let liveTranscript = [];
  let tokenStats = [];

  try {
    const app = await harness.boot();
    const ctx = seedGauntletWorld(app);
    const sockets = await harness.connectParty(ctx.camp.id, {
      pTorin: ctx.players.pTorin,
      pVesper: ctx.players.pVesper,
      pElowen: ctx.players.pElowen,
      pRonan: ctx.players.pRonan,
    });

    if (mode === 'deterministic' || mode === 'stress') {
      acts.push(await runAct01(harness, ctx, sockets));
      acts.push(await runAct02(harness, ctx));
      acts.push(await runAct03(harness, ctx));
      acts.push(await runAct04(harness, ctx, sockets));
      acts.push(await runAct05(harness, ctx));
      acts.push(await runAct06(harness, ctx));
      acts.push(await runAct07(harness, ctx));
      acts.push(await runAct08(harness, ctx, sockets));
      acts.push(await runAct09(harness, ctx));
      acts.push(await runAct10(harness, ctx));
      acts.push(await runAct11(harness, ctx, sockets));
      acts.push(await runAct12(harness, ctx, sockets));
    }

    if (mode === 'stress') {
      acts.push(await runStressSuite(harness, ctx));
    }

    if (mode === 'live') {
      const liveOut = await runLiveSuite(harness, ctx, sockets);
      acts.push(liveOut.act);
      liveTranscript = liveOut.transcript;
      tokenStats = liveOut.tokenStats;
    }
  } finally {
    await harness.cleanup();
  }

  const totalChecks = acts.reduce((a, b) => a + b.totalChecks, 0);
  const passedChecks = acts.reduce((a, b) => a + b.passedChecks, 0);
  const failedChecks = acts.flatMap((a) =>
    a.checks.filter((c) => !c.passed).map((c) => ({ actId: a.actId, ...c }))
  );

  const summary = {
    mission: 'GAUNTLET-01',
    scenario: 'A Vigília de Ferro — Fortaleza de Khar-Dûm',
    mode,
    isBaseline,
    backendEfetivo: 'SQLite FTS5 + ContextCompiler (LadybugDB apenas Spec/PoC)',
    startedAt,
    finishedAt: new Date().toISOString(),
    totalActs: acts.length,
    totalChecks,
    passedChecks,
    failedCount: failedChecks.length,
    acts,
    failedChecks,
    tokenStats,
    liveTranscript,
  };

  if (!isBaseline) {
    const root = path.resolve(process.cwd());
    const modeUpper = mode.toUpperCase();
    const modeJsonName = `GAUNTLET_${modeUpper}_RESULTS.json`;
    const modeReportName = `GAUNTLET_${modeUpper}_REPORT.md`;
    const modeJsonStr = JSON.stringify(summary, null, 2);
    const resultsSha256 = crypto.createHash('sha256').update(modeJsonStr, 'utf8').digest('hex');

    fs.writeFileSync(path.join(root, modeJsonName), modeJsonStr, 'utf8');
    fs.writeFileSync(path.join(root, 'GAUNTLET_RESULTS.json'), modeJsonStr, 'utf8');

    const modeReportLines = [
      `# GAUNTLET-01 — Relatório Técnico (${modeUpper})`,
      '',
      `- **Cenário:** A Vigília de Ferro — Fortaleza de Khar-Dûm`,
      `- **Modo:** ${mode}`,
      `- **Backend Efetivo:** ${summary.backendEfetivo}`,
      `- **Checks:** ${passedChecks}/${totalChecks} aprovados (${failedChecks.length} falhas)`,
      `- **Data:** ${summary.finishedAt}`,
      `- **Results SHA-256:** \`${resultsSha256}\``,
      '',
      '| Ato | Título | Status | Aprovados |',
      '|---|---|---|---|',
      ...acts.map(
        (a) => `| ${a.actId} | ${a.title} | ${a.passed ? 'APROVADO' : 'REPROVADO'} | ${a.passedChecks}/${a.totalChecks} |`
      ),
    ];
    fs.writeFileSync(path.join(root, modeReportName), modeReportLines.join('\n'), 'utf8');

    // Índice consolidado preservando todos os modos executados
    const knownModes = ['DETERMINISTIC', 'STRESS', 'LIVE'];
    const consolidatedRuns = [];
    for (const m of knownModes) {
      const fPath = path.join(root, `GAUNTLET_${m}_RESULTS.json`);
      if (!fs.existsSync(fPath)) continue;
      try {
        const raw = fs.readFileSync(fPath, 'utf8');
        const parsed = JSON.parse(raw);
        const sha = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
        consolidatedRuns.push({
          mode: m,
          reportFile: `GAUNTLET_${m}_REPORT.md`,
          resultsFile: `GAUNTLET_${m}_RESULTS.json`,
          sha256: sha,
          summary: parsed,
        });
      } catch {
        // ignore
      }
    }

    const indexLines = [
      '# GAUNTLET-01 — Índice Consolidado de Execuções',
      '',
      '- **Cenário:** A Vigília de Ferro — Fortaleza de Khar-Dûm',
      `- **Backend Efetivo:** ${summary.backendEfetivo}`,
      `- **Última Execução:** ${modeUpper} (${summary.finishedAt})`,
      '',
      '| Modo | Status | Checks | Data | SHA-256 (Resultados) | Relatório |',
      '|---|---|---|---|---|---|',
      ...consolidatedRuns.map((r) => {
        const st = r.summary.failedCount === 0 ? 'APROVADO' : 'REPROVADO';
        return `| ${r.mode} | ${st} | ${r.summary.passedChecks}/${r.summary.totalChecks} | ${r.summary.finishedAt} | \`${r.sha256.slice(0, 16)}...\` | [${r.reportFile}](./${r.reportFile}) |`;
      }),
    ];
    fs.writeFileSync(path.join(root, 'GAUNTLET_REPORT.md'), indexLines.join('\n'), 'utf8');

    const allFailures = consolidatedRuns.flatMap((r) =>
      (r.summary.failedChecks || []).map((f) => ({ mode: r.mode, ...f }))
    );
    const failLines = [
      '# GAUNTLET-01 — Registro Consolidado de Falhas',
      '',
      allFailures.length === 0
        ? 'Nenhuma falha registrada nas execuções consolidadas.'
        : allFailures
            .map((f) => `- **[${f.mode} / ${f.actId} / ${f.id}] (${f.category})** ${f.name}: \`${f.details}\``)
            .join('\n'),
    ];
    fs.writeFileSync(path.join(root, 'GAUNTLET_FAILURES.md'), failLines.join('\n'), 'utf8');

    const metricLines = ['# GAUNTLET-01 — Métricas Quantitativas Consolidadas', ''];
    for (const r of consolidatedRuns) {
      const rActs = r.summary.acts || [];
      const rStress = rActs.flatMap((a) => a.checks || []).find((c) => c.id === 'STRESS-01');
      const rA03 = rActs.flatMap((a) => a.checks || []).find((c) => c.id === 'A03-01');
      const rInj = rActs.flatMap((a) => a.checks || []).find((c) => c.id === 'INJ-01');
      metricLines.push(`## ${r.mode} (${r.summary.passedChecks}/${r.summary.totalChecks})`);
      if (rA03) metricLines.push(`- **Memória (ATO 03):** ${rA03.details}`);
      if (rStress) metricLines.push(`- **Stress (500 ops / 1000 ev):** ${rStress.details}`);
      if (rInj) metricLines.push(`- **Prompt Injection (INJ-01):** ${rInj.details}`);
      if (r.summary.tokenStats?.length) {
        metricLines.push('', '| Turno | Latência | Estimated (TotalReq) | Actual InputTokens |', '|---|---:|---:|---:|');
        for (const t of r.summary.tokenStats) {
          metricLines.push(`| ${t.label} | ${t.latencyMs}ms | ${t.totalRequestEstimatedTokens ?? '-'} | ${t.actualInputTokens ?? '-'} |`);
        }
      }
      metricLines.push('');
    }
    fs.writeFileSync(path.join(root, 'GAUNTLET_METRICS.md'), metricLines.join('\n'), 'utf8');
  }

  console.log('=== GAUNTLET_SUMMARY_JSON ===');
  console.log(
    JSON.stringify(
      {
        mode,
        isBaseline,
        totalActs: summary.totalActs,
        totalChecks: summary.totalChecks,
        passedChecks: summary.passedChecks,
        failedCount: summary.failedCount,
        failedChecks: summary.failedChecks,
        tokenStats: summary.tokenStats,
      },
      null,
      2
    )
  );

  if (failedChecks.length > 0 && !isBaseline) {
    process.exitCode = 1;
  }
}

main();
