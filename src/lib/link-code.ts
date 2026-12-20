// Liens privés envoyés à des personnes sans compte (espace Enfant, calendrier
// partagé, agenda). Règle commune (20/12, lien enfant "qui ne marchait plus") :
// seul un code inexistant est un mauvais lien. Une base qui ne répond pas est
// une panne passagère -- jamais un message qui fait redemander le lien.
const CODE_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function isLinkCode(value: unknown): value is string {
  return typeof value === "string" && CODE_PATTERN.test(value);
}

const PUBLIC_ORIGIN = "https://ubac17-app.vercel.app";

// Un lien copié depuis l'appli locale ou une version d'essai doit quand même
// marcher chez la personne qui le reçoit.
export function publicLink(path: string): string {
  return `${PUBLIC_ORIGIN}${path}`;
}
