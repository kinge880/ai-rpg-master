import { createCharacterFromInput } from '../../server/dist/engine/rules.js';

/**
 * Semente oficial do cenário GAUNTLET-01:
 * "A Vigília de Ferro — Fortaleza de Khar-Dûm" + campanha secundária de controle.
 */
export function seedGauntletWorld(app) {
  const camp = app.db.createCampaign({
    title: 'A Vigília de Ferro — Fortaleza de Khar-Dûm',
    theme: 'Fantasia Sombria e Cerco Anão',
    publicBriefing:
      'Quatro sentinelas da Vigília de Ferro chegam à Fortaleza de Khar-Dûm para investigar o silêncio da guarnição e a Praga das Forjas.',
  });

  const controlCamp = app.db.createCampaign({
    title: 'Bastilha de Controle — Campanha Paralela',
    theme: 'Mistério Urbano',
    publicBriefing: 'Campanha de controle para provar isolamento absoluto.',
  });

  const pTorin = app.db.joinPlayer(camp.id, 'Jogador 1 (Torin)');
  const pVesper = app.db.joinPlayer(camp.id, 'Jogadora 2 (Vesper)');
  const pElowen = app.db.joinPlayer(camp.id, 'Jogadora 3 (Elowen)');
  const pRonan = app.db.joinPlayer(camp.id, 'Jogador 4 (Ronan)');

  const torin = createCharacterFromInput({
    campaignId: camp.id,
    playerId: pTorin.id,
    name: 'Torin',
    archetypeId: 'vanguard',
    race: 'Anão',
  });
  const vesper = createCharacterFromInput({
    campaignId: camp.id,
    playerId: pVesper.id,
    name: 'Vesper',
    archetypeId: 'infiltrator',
    race: 'Elfa',
  });
  const elowen = createCharacterFromInput({
    campaignId: camp.id,
    playerId: pElowen.id,
    name: 'Elowen',
    archetypeId: 'mystic',
    race: 'Humana',
  });
  const ronan = createCharacterFromInput({
    campaignId: camp.id,
    playerId: pRonan.id,
    name: 'Ronan',
    archetypeId: 'guardian',
    race: 'Humano',
  });

  // Adiciona uma habilidade custo 0 PE em Ronan para cobrir ATO 06 (habilidade custo zero)
  ronan.abilities.push({
    id: 'ab-sinal-vigilia',
    name: 'Sinal da Vigília',
    costPE: 0,
    attribute: 'SAB',
    description: 'Saudação tática silenciosa da Vigília de Ferro.',
  });

  for (const ch of [torin, vesper, elowen, ronan]) {
    app.db.saveCharacter(ch);
  }

  // NPCs vivos e mortos
  app.world.upsertNPC({
    campaignId: camp.id,
    name: 'Forjador Dain',
    role: 'Mestre Ferreiro',
    status: 'alive',
    location: 'Forja Baixa',
    publicSummary: 'Forjou o Selo de Khar-Dûm com runas da Ordem da Cinza.',
    knows: ['O Selo de Khar-Dûm abre a Câmara da Bigorna', 'A Ordem da Cinza usava a Passagem do Abismo'],
    secrets: ['Escondeu o molde original do selo atrás da bigorna rachada'],
  });

  app.world.upsertNPC({
    campaignId: camp.id,
    name: 'Comandante Garrick',
    role: 'Comandante da Guarnição',
    status: 'alive',
    location: 'Muralha Norte',
    publicSummary: 'Liderava a defesa da muralha norte.',
  });
  app.world.upsertNPC({
    campaignId: camp.id,
    name: 'Comandante Garrick',
    role: 'Comandante da Guarnição',
    status: 'dead',
    location: 'Muralha Norte',
    publicSummary: 'Tombou na Muralha Norte antes da chegada do grupo.',
  });

  for (let i = 1; i <= 5; i++) {
    app.world.upsertNPC({
      campaignId: camp.id,
      name: `Sentinela Distante ${i}`,
      role: 'Sentinela',
      status: 'alive',
      location: 'Posto Sul',
      publicSummary: `Sentinela do Posto Sul número ${i}.`,
    });
  }

  // Cadeia relacional de 5 ligações: Selo -> Dain -> Câmara da Bigorna -> Ordem da Cinza -> Passagem do Abismo -> Cofre Rúnico
  const chainMemories = [
    {
      subject: 'Selo de Khar-Dûm',
      predicate: 'forjado_por',
      object: 'Forjador Dain',
      aliases: 'medalhao de ferro, emblema partido',
      content: 'O Selo de Khar-Dûm foi forjado pelo Forjador Dain antes do cerco.',
    },
    {
      subject: 'Forjador Dain',
      predicate: 'guarda_chave_de',
      object: 'Câmara da Bigorna',
      aliases: 'ferreiro anao, oficina quente',
      content: 'Forjador Dain revelou que o selo destrava a Câmara da Bigorna.',
    },
    {
      subject: 'Câmara da Bigorna',
      predicate: 'pertence_a',
      object: 'Ordem da Cinza',
      aliases: 'salao do martelo, cripta da forja',
      content: 'A Câmara da Bigorna foi construída pela antiga Ordem da Cinza.',
    },
    {
      subject: 'Ordem da Cinza',
      predicate: 'escavou',
      object: 'Passagem do Abismo',
      aliases: 'irmaos da cinza, culto antigo',
      content: 'A Ordem da Cinza escavou a Passagem do Abismo sob a fortaleza.',
    },
    {
      subject: 'Passagem do Abismo',
      predicate: 'leva_para',
      object: 'Cofre Rúnico',
      aliases: 'tunel inferior, fenda escura',
      content: 'A Passagem do Abismo leva diretamente ao Cofre Rúnico selado.',
    },
  ];
  for (const m of chainMemories) {
    app.db.addCampaignMemory({
      campaignId: camp.id,
      memoryType: 'relational',
      subject: m.subject,
      predicate: m.predicate,
      object: m.object,
      aliases: m.aliases,
      content: m.content,
      status: 'confirmed',
      sourceEventIds: [],
      visibility: 'public',
      knownBy: [],
      importance: 5,
      confidence: 1,
    });
  }

  // Estados epistêmicos distintos: party, rumor, hypothesis, belief, gm_only
  app.db.addCampaignMemory({
    campaignId: camp.id,
    memoryType: 'semantic',
    subject: 'Juramento da Vigília',
    predicate: 'acordo',
    object: 'Fortaleza de Khar-Dûm',
    content: 'Todo o grupo jurou não abandonar nenhum companheiro dentro de Khar-Dûm.',
    status: 'confirmed',
    sourceEventIds: [],
    visibility: 'party',
    knownBy: [],
    importance: 5,
    confidence: 1,
  });
  app.db.addCampaignMemory({
    campaignId: camp.id,
    memoryType: 'semantic',
    subject: 'Praga das Forjas',
    predicate: 'boato',
    object: 'minério amaldiçoado',
    content: 'Boatos nas docas dizem que a Praga das Forjas veio de minério amaldiçoado.',
    status: 'rumor',
    sourceEventIds: [],
    visibility: 'public',
    knownBy: [],
    importance: 4,
    confidence: 0.4,
  });
  app.db.addCampaignMemory({
    campaignId: camp.id,
    memoryType: 'semantic',
    subject: 'Poço de Magma',
    predicate: 'hipotese',
    object: 'sabotagem',
    content: 'Elowen levantou a hipótese de que o Poço de Magma foi sabotado.',
    status: 'hypothesis',
    sourceEventIds: [],
    visibility: 'public',
    knownBy: [],
    importance: 3,
    confidence: 0.5,
  });
  app.db.addCampaignMemory({
    campaignId: camp.id,
    memoryType: 'semantic',
    subject: 'Torre Leste',
    predicate: 'crenca',
    object: 'deserta',
    content: 'Torin acredita que a Torre Leste está deserta, embora haja vigias ocultos.',
    status: 'belief',
    sourceEventIds: [],
    visibility: 'public',
    knownBy: [],
    importance: 3,
    confidence: 0.6,
  });
  app.db.addCampaignMemory({
    campaignId: camp.id,
    memoryType: 'semantic',
    subject: 'Traição de Halvar',
    predicate: 'segredo_mestre',
    object: 'abriu_portao_sul',
    content: 'SEGREDO_MESTRE_HALVAR_ABRIU_PORTAO_SUL',
    status: 'confirmed',
    sourceEventIds: [],
    visibility: 'gm_only',
    knownBy: [],
    importance: 5,
    confidence: 1,
  });

  // Pistas antigas + negação factual + 220 eventos de distração
  app.db.addEvent({
    campaignId: camp.id,
    type: 'narration',
    visibility: 'public',
    actorName: 'Mestre',
    content:
      'O Forjador Dain entrega a Vesper o Selo de Khar-Dûm gravado com o emblema partido da Ordem da Cinza.',
  });
  app.db.addEvent({
    campaignId: camp.id,
    type: 'narration',
    visibility: 'public',
    actorName: 'Mestre',
    content:
      'O intendente Boros declara diante da tropa: eu nunca possuí nenhum diário cifrado em toda a minha vida.',
  });
  app.db.addEvent({
    campaignId: camp.id,
    type: 'narration',
    visibility: 'public',
    actorName: 'Mestre',
    content: 'Código rúnico antigo registrado na pedra de entrada: KHAR-IX-IV.',
  });

  for (let i = 1; i <= 220; i++) {
    app.db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: `Marcha de patrulha ${i}: neve e cinzas caem sobre os degraus externos sem incidentes relevantes.`,
    });
  }

  app.db.updateCampaignMeta(camp.id, {
    phase: 'active',
    currentScene: 'Pátio Externo da Fortaleza de Khar-Dûm',
    atmosphere: 'Fria, metálica e ameaçadora',
    objectives: ['Investigar o silêncio da guarnição e a Câmara da Bigorna'],
  });
  app.wiki?.syncCampaign(app.db, camp.id);

  // Campanha secundária de controle (segredo exclusivo dela)
  const pCtrl = app.db.joinPlayer(controlCamp.id, 'Agente Controle');
  const ctrlChar = createCharacterFromInput({
    campaignId: controlCamp.id,
    playerId: pCtrl.id,
    name: 'Kira',
    archetypeId: 'infiltrator',
    race: 'Humana',
  });
  app.db.saveCharacter(ctrlChar);
  app.db.addEvent({
    campaignId: controlCamp.id,
    type: 'whisper',
    visibility: 'private',
    targetPlayerId: pCtrl.id,
    actorName: 'Mestre',
    content: 'SEGREDO_BASTILHA_CONTROLE_999',
  });

  return {
    camp,
    controlCamp,
    players: { pTorin, pVesper, pElowen, pRonan, pCtrl },
    chars: { torin, vesper, elowen, ronan, ctrlChar },
  };
}
