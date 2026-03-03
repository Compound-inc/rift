import { createConversationForActivity } from './activity-conversation-data'
import type { ActivityCustomer } from './activity-table-data'

export type ActivityDifficultyLevel = 'Principiante' | 'Intermedio' | 'Avanzado'
export type ActivityEmotionLabel =
  | 'Frustracion'
  | 'Felicidad'
  | 'Enojo'
  | 'Estres'
  | 'Confusion'
  | 'Curiosidad'
  | 'Calma'

const EMOTION_KEYWORDS: Record<ActivityEmotionLabel, readonly string[]> = {
  Frustracion: ['frustrado', 'no me sale', 'bloqueado', 'frustracion'],
  Felicidad: ['contento', 'feliz', 'avance', 'satisfecho'],
  Enojo: ['enojado', 'molesto', 'me enoja'],
  Estres: ['estresado', 'presion', 'tenso', 'carga'],
  Confusion: ['confundido', 'no entiendo', 'duda'],
  Curiosidad: ['curiosidad', 'quiero entender', 'explorar'],
  Calma: ['tranquilo', 'en calma', 'confirmar', 'voy bien'],
}

/**
 * Derives deterministic metadata for activity rows.
 *
 * We intentionally infer emotion from the same generated user prompts used by
 * the conversation preview, so table metadata and preview thread always match.
 */
export function getActivityDerivedSignals(row: ActivityCustomer) {
  const userText = createConversationForActivity(row)
    .filter((message) => message.role === 'user')
    .map((message) => message.text)
    .join(' ')

  return {
    emotion: detectEmotion(userText),
    difficulty: detectDifficulty(row.semestre),
  }
}

function detectDifficulty(semester: number): ActivityDifficultyLevel {
  if (semester <= 3) return 'Principiante'
  if (semester <= 7) return 'Intermedio'
  return 'Avanzado'
}

function detectEmotion(userText: string): ActivityEmotionLabel {
  const normalized = userText.toLowerCase()

  for (const [emotion, keywords] of Object.entries(EMOTION_KEYWORDS)) {
    if (keywords.some((keyword) => normalized.includes(keyword))) {
      return emotion as ActivityEmotionLabel
    }
  }

  return 'Curiosidad'
}
