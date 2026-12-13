// Règles "tout le club", en un seul endroit (audit du 13/12) : elles étaient
// recopiées dans page.tsx (carte du Bureau), la route /api/event-participants
// ("Qui sera là ?") et calendar-view.tsx -- c'est en corrigeant une seule copie
// qu'étaient nés les oublis (Christian absent du Noël, 07/12). Testées dans
// event-audience.test.ts.

// Un événement "tout le club" : ni équipe, ni équipes ciblées, ni personnes
// ciblées ("À faire"). Une réunion ou un entraînement n'en est jamais un pour
// les présences ouvertes à tous.
export function isWholeClubEvent(event: {
  teamId: string | null;
  targetTeamIds: string[] | null;
  targetProfileIds: string[] | null;
  eventType: string | null;
}): boolean {
  return (
    !event.teamId &&
    !event.targetTeamIds?.length &&
    !event.targetProfileIds?.length &&
    event.eventType !== "REUNION" &&
    event.eventType !== "TRAINING"
  );
}

// Qui compte parmi les présents d'un événement tout le club :
// - une fiche dans au moins une vraie équipe (même archivée : sa réponse a été
//   donnée quand elle jouait) ;
// - une fiche sans équipe (dirigeant, coach qui ne joue pas), sauf archivée ;
// - jamais une fiche dont TOUTES les équipes sont des équipes démo.
export function countsInWholeClubEvent(member: {
  archived: boolean;
  teamIsDemo: boolean[];
}): boolean {
  if (member.teamIsDemo.length === 0) return !member.archived;
  return member.teamIsDemo.some((isDemo) => !isDemo);
}
