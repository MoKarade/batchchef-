// Ce que le serveur MCP ANNONCE : sept outils, leur description et leur schéma d'entrée.
//
// Séparé de `outils.ts` (qui les EXÉCUTE) pour une raison précise : l'exécution touche la
// base et les Server Actions, donc `@/auth`, donc next-auth — impossible à charger hors de
// Next. Un test qui veut seulement vérifier ce qu'on annonce n'a pas à démarrer une moitié
// d'application pour le lire. La déclaration est de la DONNÉE ; elle se teste comme telle.
//
// ⚠️ Une déclaration sans exécution est un mensonge : Claude appellerait un outil que le
// `switch` d'`outils.ts` ne connaît pas. La correspondance entre les deux fichiers est
// verrouillée dans les deux sens par `tests/mcp.test.ts`.
//
// ⚠️ La DESCRIPTION est la seule chose sur laquelle Claude choisit un outil. Un outil qui
// modifie les données de Marc commence donc par « ÉCRIT. » — sinon il serait appelé comme
// s'il était inoffensif. Verrouillé aussi.

export const OUTILS_MCP = [
  {
    name: "batchchef_chercher_recettes",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "Cherche dans les recettes de Marc et le catalogue de découverte (des milliers de " +
      "recettes). " +
      "Donne `ingredients` pour trouver ce qui se cuisine avec ce qu'il a sous la main : la " +
      "réponse dit pour chaque recette ce qui est COUVERT et ce qui MANQUE. `texte` cherche " +
      "par titre. Les deux se combinent.",
    inputSchema: {
      type: "object",
      properties: {
        ingredients: { type: "array", items: { type: "string" } },
        texte: { type: "string" },
        source: { type: "string", enum: ["catalogue", "mes-recettes", "tout"] },
      },
    },
  },
  {
    name: "batchchef_lire_recette",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Lit une recette en entier : ingrédients avec quantités, et préparation.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number" },
        source: { type: "string", enum: ["catalogue", "mes-recettes"] },
      },
      required: ["id", "source"],
    },
  },
  {
    name: "batchchef_lister_batchs",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "Liste les batchs de cuisine de Marc avec leur statut (planifié, courses, cuisine, " +
      "terminé), leurs recettes et le budget d'épicerie estimé.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "batchchef_lire_liste_epicerie",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "La liste d'épicerie d'un batch : articles, quantités agrégées, ce qui est déjà pris, " +
      "et le montant estimé restant. Sel, poivre et eau n'y figurent jamais (ils ne " +
      "s'achètent pas à la recette).",
    inputSchema: {
      type: "object",
      properties: { batchId: { type: "number" } },
      required: ["batchId"],
    },
  },
  {
    name: "batchchef_creer_batch",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "ÉCRIT. Crée un batch de cuisine à partir de recettes de la bibliothèque de Marc, avec " +
      "le nombre de portions voulu pour chacune. Génère la liste d'épicerie agrégée et son " +
      "estimation de prix. Utilise batchchef_ajouter_recette_du_catalogue d'abord si la " +
      "recette n'est pas encore dans sa bibliothèque.",
    inputSchema: {
      type: "object",
      properties: {
        nom: { type: "string" },
        recettes: {
          type: "array",
          items: {
            type: "object",
            properties: { id: { type: "number" }, portions: { type: "number" } },
            required: ["id", "portions"],
          },
        },
      },
      required: ["nom", "recettes"],
    },
  },
  {
    name: "batchchef_ajouter_recette_du_catalogue",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "ÉCRIT. Copie une ou plusieurs recettes du catalogue vers la bibliothèque de Marc. " +
      "Sans appel LLM, sans coût. Les recettes déjà présentes sont ignorées.",
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "number" } } },
      required: ["ids"],
    },
  },
  {
    name: "batchchef_cocher_article",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "ÉCRIT. Marque un article de liste d'épicerie comme pris (ou le décoche).",
    inputSchema: {
      type: "object",
      properties: { articleId: { type: "number" }, pris: { type: "boolean" } },
      required: ["articleId", "pris"],
    },
  },
  {
    name: "batchchef_semaine",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "Lit la proposition de la semaine en cours (les quatre plats suggérés et le budget estimé d'épicerie).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "batchchef_gerer_batch",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "ÉCRIT. Met à jour le statut d'un batch (planifie, courses, cuisine, termine avec ajout à l'historique) ou supprime un batch.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["statut", "supprimer"] },
        batchId: { type: "number" },
        statut: { type: "string", enum: ["planifie", "courses", "cuisine", "termine"] },
      },
      required: ["action", "batchId"],
    },
  },
  {
    name: "batchchef_gerer_epicerie",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "ÉCRIT. Ajoute un article manuel (ajouter), supprime un article (supprimer) ou coche/décoche toute la liste d'un batch (cocher_tout).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["ajouter", "supprimer", "cocher_tout"] },
        batchId: { type: "number" },
        articleId: { type: "number" },
        nom: { type: "string" },
        qty: { type: "number" },
        unit: { type: "string", enum: ["g", "ml", "unite"] },
        estCost: { type: "number" },
        pris: { type: "boolean" },
      },
      required: ["action"],
    },
  },
  {
    name: "batchchef_gerer_recette",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "ÉCRIT. Crée une nouvelle recette dans la bibliothèque de Marc (creer) ou supprime une recette perso inutilisée (supprimer).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["creer", "supprimer"] },
        recipeId: { type: "number" },
        titre: { type: "string" },
        servings: { type: "number" },
        instructions: { type: "string" },
        ingredients: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              qty: { type: "number" },
              unit: { type: "string", enum: ["g", "ml", "unite"] },
              note: { type: "string" },
            },
            required: ["name"],
          },
        },
      },
      required: ["action"],
    },
  },
  {
    name: "batchchef_historique",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "Consulte l'historique des plats cuisinés par Marc (dates, portions, batchs terminés).",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "number" } },
    },
  },
] as const;

