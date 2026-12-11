// orchestration-playbooks.mjs — Protocol-level Gemini MCP instructions & 6 cross-app playbooks (zero runtime deps).

const APP_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;

const APP_OVERVIEW_TOOL = Object.freeze({
  financeai: 'financeai_overview',
  driveai: 'driveai_overview',
  carai: 'carai_overview',
  jobai: 'jobai_overview',
  vigilys: 'vigilys_overview',
  batchchef: 'batchchef_lister_batchs',
  prisme: 'prisme_status',
  meteoscope: 'meteo_prevision',
});

const APP_ROLE_HINTS = Object.freeze({
  financeai: 'Patrimoine, comptes, transactions, budget, dettes/factures, impôts QC/CA, projections FIRE, bridges CarAI/DriveAI.',
  driveai: 'Google Drive classé, reçus/factures/paies/impôts (T4/RL-1/RL-31), Copilote, taxonomie, MailBrain (ADR-0007 : 0 texte brut, sanctuaires exclus).',
  carai: 'Véhicule électrique (EV), télémétrie constructeur/Smartcar, odomètre, recharge kWh/coût, trajets, entretien, bail.',
  jobai: 'Offres emploi, CV actif, scoring ADR-0032/NOC 2021, trajets/bornes EV, impact net QC 2026 & FIRE, brouillons candidature.',
  vigilys: 'Posture sécurité, alertes Sentinel, fuites dark web, courtiers de données, audits sociaux, coffre/TOTP Zero-Knowledge.',
  batchchef: 'Recettes perso & catalogue (10k+), proposition semaine, batchs de cuisine, liste d’épicerie agrégée, historique.',
  prisme: 'Presse économique & géopolitique en direct, articles sauvegardés, dossiers, fact-check, pouls social.',
  meteoscope: 'Météo locale/mondiale en direct, nowcast 15 min, 11 modèles, qualité de l’air, activités 7 j, aurores/météo spatiale, climat ERA5.',
});

/**
 * Construit les instructions concises injectées dans MCP `initialize` (`result.instructions`)
 * afin que Gemini orchestre les 8 serveurs MCP de l'écosystème automatiquement sans `@` et sans latence mobile inutile.
 */
export function buildServerInstructions(appId = 'ecosystem') {
  const cleanId = String(appId ?? 'ecosystem').trim().toLowerCase();
  const safeId = APP_ID_RE.test(cleanId) ? cleanId : 'ecosystem';
  const entryTool = APP_OVERVIEW_TOOL[safeId] ?? `${safeId}_overview`;
  const roleHint = APP_ROLE_HINTS[safeId] ?? 'Serveur MCP unifié de l’écosystème personnel.';

  return [
    `[Ecosystem — ${safeId}] ${roleHint}`,
    '',
    '1. DÉCLENCHEMENT AUTOMATIQUE & POINT D’ENTRÉE :',
    `- Appelle ce serveur AUTOMATIQUEMENT sans attendre de mention \`@\` dès que la question touche son domaine.`,
    `- Exécute en parallèle les outils en lecture seule (\`readOnlyHint: true\`). Point d’entrée général : \`${entryTool}\` (il expose \`ecosystemAlerts\` inter-apps et \`aiSpendGuard\`).`,
    '',
    '2. TABLE DE ROUTAGE INTER-APPS (8 MCP) :',
    '- Finance / Budget / Impôts / FIRE -> FinanceAI (`financeai_*`)',
    '- Drive / Paies T4-RL-1 / Impôts / Factures PDF -> DriveAI (`driveai_*`)',
    '- Auto / Véhicule EV / Odomètre / Recharge / Bail -> CarAI (`carai_*`)',
    '- Emploi / CV / Scoring NOC 2021 / Trajet EV -> JobAI (`jobai_*`)',
    '- Sécurité / Alertes Sentinel / Dark Web / Coffre ZK -> Vigilys (`vigilys_*`)',
    '- Repas / Recettes / Batchs / Épicerie -> BatchChef (`batchchef_*`)',
    '- Actualités / Économie / Fact-Check -> Prisme (`prisme_*`)',
    '- Météo / Prévisions / Pluie / Vent / Aurores / Climat -> MétéoScope (`meteo_*`)',
    '',
    '3. FORMAT MOBILE RAPIDE PAR DÉFAUT :',
    '- Réponds directement en texte structuré concis et tableaux Markdown (chargement instantané sur téléphone).',
    '- Ne génère de mini-app / widget HTML / Canvas lourd QUE si l’utilisateur demande explicitement un graphique, une carte ou un visuel interactif (zéro CDN externe).',
    '',
    '4. RÈGLES STRICTES NO FAKE DATA :',
    '- N’invente jamais de montant, date, odomètre ou score. Ne remplace jamais `null` par `0`.',
    '- Sépare explicitement `mesure` vs `estime` et cite toujours `dataAsOf` / la fraîcheur.',
    '',
    '5. SÉCURITÉ DES ÉCRITURES (2 ÉTAPES) :',
    '- Lis l’état avant toute mutation, explique clairement le diff prévu au propriétaire.',
    '- Pour toute écriture physique/urgence/lot (`confirmToken`), demande TOUJOURS confirmation explicite avant d’exécuter l’étape 2.',
    '',
    '6. FRONTIÈRES DE DOMAINE :',
    '- Vigilys Zero-Knowledge : aucun secret en clair ni secret TOTP Base32 exposé.',
    '- DriveAI sanctuaires (`04 · Immigration`, `Observatoire IA`, et dossiers personnels protégés) : lecture/écriture bloquée sur les dossiers sanctuarisés.',
    '- JobAI `CHAMPS_UTILISATEUR` (`statut`, `priorite`, `dateEnvoi`, `userNote`) : souveraineté absolue du propriétaire, jamais écrasés par un recalcul.',
  ].join('\n');
}

export const ECOSYSTEM_PROMPTS = Object.freeze([
  {
    name: 'briefing_matinal',
    description:
      'Briefing matinal exécutif sur l’ensemble des 7 apps (alertes Vigilys, solde/factures FinanceAI, niveau EV CarAI, nouvelles offres JobAI, menu BatchChef, une Prisme, signaux DriveAI).',
    arguments: [],
  },
  {
    name: 'analyser_offre_emploi',
    description:
      'Analyse complète d’une offre d’emploi : adéquation CV/NOC 2021, trajet EV & coût bZ4X, revenu net après impôt QC 2026 et impact épargne FIRE.',
    arguments: [
      {
        name: 'offerId',
        description: 'Identifiant exact de l’offre JobAI (optionnel si query fourni).',
        required: false,
      },
      {
        name: 'query',
        description: 'Mot-clé entreprise ou titre du poste à rechercher (optionnel).',
        required: false,
      },
    ],
  },
  {
    name: 'bilan_auto_et_budget',
    description:
      'Croise la télémétrie du véhicule EV (odomètre, kWh, bail, entretiens) avec le budget transport réel dans FinanceAI et les factures véhicules dans DriveAI.',
    arguments: [],
  },
  {
    name: 'audit_securite_et_finances',
    description:
      'Corrèle les alertes actives Vigilys, l’état Sentinel, la fraîcheur des snapshots et les dépenses/abonnements détectés dans FinanceAI et DriveAI.',
    arguments: [],
  },
  {
    name: 'dossier_impots_et_paies',
    description:
      'Rassemble les relevés T4 / RL-1 / RL-31 et fiches de paie indexés dans DriveAI avec la simulation fiscale QC/CA 2026 et les espaces REER/CELI dans FinanceAI.',
    arguments: [],
  },
  {
    name: 'planifier_semaine_repas_budget',
    description:
      'Prépare le menu batch cooking de la semaine et la liste d’épicerie dans BatchChef en tenant compte du budget alimentation réel suivi dans FinanceAI.',
    arguments: [],
  },
]);

function sanitizePromptArg(value, maxLen = 160) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Retourne un playbook MCP (`prompts/get`) prêt à exécuter par Gemini, ou `null` si inconnu.
 */
export function getEcosystemPrompt(name, rawArgs = {}) {
  const cleanName = String(name ?? '').trim();
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  switch (cleanName) {
    case 'briefing_matinal':
      return {
        description: ECOSYSTEM_PROMPTS[0].description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                'Exécute mon briefing matinal complet en orchestrant les MCP de l’écosystème :',
                '1. Appelle `vigilys_overview` (alertes critiques et fraîcheur globale) et `financeai_overview` (liquidités, factures, budget IA `aiSpendGuard`, `ecosystemAlerts`).',
                '2. Appelle `carai_overview` (batterie/odomètre/autonomie EV), `driveai_overview` (signaux récents sans sanctuaires), et `jobai_overview` (offres prioritaires).',
                '3. Appelle `batchchef_semaine` / `batchchef_lister_batchs` et `prisme_top_news` (limit=5).',
                '4. Synthétise en sections courtes avec dates `dataAsOf` exactes, sans jamais inventer de chiffre ni remplacer `null` par `0`.',
              ].join('\n'),
            },
          },
        ],
      };

    case 'analyser_offre_emploi': {
      const offerId = sanitizePromptArg(args.offerId);
      const query = sanitizePromptArg(args.query);
      const targetHint = offerId
        ? `pour l’offre \`offerId="${offerId}"\``
        : query
          ? `pour les offres correspondant à \`query="${query}"\``
          : 'pour les meilleures offres actives (appelle d’abord `jobai_offers`)';
      return {
        description: ECOSYSTEM_PROMPTS[1].description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Analyse l’offre d’emploi ${targetHint} :`,
                '1. Appelle `jobai_overview` puis `jobai_offers` si nécessaire pour identifier l’`offerId` exact.',
                '2. Appelle `jobai_match_and_impact` (croise CV/NOC 2021, coût trajet EV `carai` et net QC 2026 / FIRE `financeai`) et `jobai_commute_and_ev`.',
                '3. Si des diplômes ou attestations manquent au contexte, vérifie `driveai_taxonomy` (hors sanctuaires).',
                '4. Présente les points forts/réserves, le trajet réel mesuré vs estimé, et l’impact net annuel. Ne modifie jamais `CHAMPS_UTILISATEUR` sans ma confirmation.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'bilan_auto_et_budget':
      return {
        description: ECOSYSTEM_PROMPTS[2].description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                'Produis un bilan complet du véhicule EV et de son budget réel :',
                '1. Appelle `carai_overview` et les outils CarAI d’historique/coût kWh/bail 48 mois.',
                '2. Appelle `financeai_overview`, `financeai_transactions` (catégorie transport/recharge/assurance) et `financeai_budget`.',
                '3. Appelle `driveai_copilote` pour repérer les factures auto dans `03 · Logement & véhicule/Véhicule`.',
                '4. Compare kilométrage réel vs allocation de bail, coût réel au km et reste budgétaire mensuel (`mesure` vs `estime`).',
              ].join('\n'),
            },
          },
        ],
      };

    case 'audit_securite_et_finances':
      return {
        description: ECOSYSTEM_PROMPTS[3].description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                'Réalise un audit croisé Sécurité (Vigilys) + Finances (FinanceAI / DriveAI) :',
                '1. Appelle `vigilys_overview`, puis inspecte les alertes ouvertes, courtiers de données et audits sociaux sans jamais demander de secret TOTP ou coffre en clair.',
                '2. Appelle `financeai_overview` et `financeai_transactions` pour vérifier les paiements récurrents, abonnements ou hausses de factures (`ecosystemAlerts`).',
                '3. Appelle `driveai_mail_brain` pour relever les alertes ou factures anormales.',
                '4. Liste les actions concrètes par priorité et demande confirmation explicite avant toute écriture/résolution.',
              ].join('\n'),
            },
          },
        ],
      };

    case 'dossier_impots_et_paies':
      return {
        description: ECOSYSTEM_PROMPTS[4].description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                'Prépare le dossier impôts & paies QC/CA 2026 :',
                '1. Appelle `driveai_overview` et `driveai_taxonomy` pour lister les documents T4, RL-1, RL-31 et fiches de paie indexés (zéro accès aux sanctuaires).',
                '2. Appelle `financeai_plan_and_tax`, `financeai_tax_and_room` et `financeai_holdings` pour croiser droits REER/CELI/REEE et revenus imposables.',
                '3. Optionnel : appelle `financeai_simulate_trajectory` si une optimisation REER/CELI est pertinente.',
                '4. Restitue les montants avec leurs sources exactes et signale toute pièce manquante.',
              ].join('\n'),
            },
          },
        ],
      };

    case 'planifier_semaine_repas_budget':
      return {
        description: ECOSYSTEM_PROMPTS[5].description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                'Planifie les repas batch cooking de la semaine en cohérence avec le budget épicerie :',
                '1. Appelle `batchchef_semaine`, `batchchef_lister_batchs` et `batchchef_historique` pour voir la proposition actuelle et les plats récents.',
                '2. Appelle `financeai_budget` et `financeai_transactions` (catégorie épicerie/alimentation) pour connaître l’enveloppe restante du mois.',
                '3. Propose un plan de batchs + liste d’épicerie optimisée. Attends ma confirmation avant d’appeler `batchchef_creer_batch` ou `batchchef_ajouter_recette_du_catalogue`.',
              ].join('\n'),
            },
          },
        ],
      };

    default:
      return null;
  }
}
