import type { ActivityCustomer } from './activity-table-data'

export type ActivityConversationMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
}

const OPENERS = [
  'Estoy estudiando {tema}.',
  'Necesito repasar {tema} para el examen.',
  'Me ayudas con una duda de {tema}?',
]

const EMOTIONAL_PREFIXES = [
  'Me siento frustrado porque no me sale.',
  'Estoy motivado y quiero practicar mas.',
  'Ando algo estresado por el examen.',
  'Me da curiosidad entenderlo bien.',
  'Estoy tranquilo, solo quiero confirmar si voy bien.',
  'Me siento confundido con este tema.',
  'Estoy contento porque ya avance y quiero subir nivel.',
] as const

const CAREER_EMOTION_PREFIXES: Record<string, readonly string[]> = {
  'Ingenieria Civil': [
    'Estoy estresado por los entregables de obra.',
    'Me siento frustrado con la carga de calculo estructural.',
    'Ando bajo presion por los proyectos del semestre.',
    'Estoy algo tenso con los tiempos del curso.',
    'Me siento satisfecho cuando logro resolver los ejercicios.',
  ],
  Arquitectura: [
    'Estoy estresado por las entregas del taller.',
    'Me siento presionado por los proyectos finales.',
    'Estoy frustrado porque no me cuadra el planteamiento.',
    'Siento mucha carga esta semana, necesito optimizar estudio.',
    'Estoy motivado por mejorar mi propuesta.',
  ],
  Psicologia: [
    'Estoy tranquilo y quiero profundizar el tema.',
    'Tengo curiosidad por entender mejor este concepto.',
    'Me siento en calma y quiero practicar mas.',
    'Estoy contento con mi avance y quiero consolidarlo.',
    'Quiero reforzar sin estresarme.',
  ],
  Mercadotecnia: [
    'Estoy confundido con la estrategia y necesito claridad.',
    'Me siento algo frustrado con los resultados.',
    'Estoy motivado para mejorar la propuesta.',
    'Tengo curiosidad por probar otro enfoque.',
    'Estoy tranquilo pero quiero confirmar decisiones.',
  ],
  Derecho: [
    'Estoy confundido con la interpretacion y necesito ordenarlo.',
    'Tengo duda sobre como argumentar esto.',
    'Estoy tranquilo, quiero confirmar criterio.',
    'Me siento frustrado porque no me queda claro.',
    'Estoy motivado por dominar esta parte.',
  ],
}

const FOCUSED_QUESTIONS = [
  'No entiendo bien {subtema}.',
  'Puedes explicarme {subtema} con pasos claros?',
  'Dame una explicacion sencilla de {subtema}.',
]

const APPLICATION_QUESTIONS = [
  'Puedes darme un ejemplo aplicado a {carrera}?',
  'Como se usa esto en {carrera}?',
  'Dame un caso practico para {carrera} sobre {subtema}.',
]

const FOLLOW_UP_QUESTIONS = [
  'Ahora dame 3 ejercicios para practicar.',
  'Hazme una mini guia para estudiarlo en 20 minutos.',
  'Resume los errores comunes para no confundirme.',
]

function fillTemplate(
  template: string,
  row: ActivityCustomer,
): string {
  return template
    .replaceAll('{tema}', row.tema)
    .replaceAll('{subtema}', row.subtema)
    .replaceAll('{carrera}', row.carrera)
}

function pickBySeed(values: readonly string[], seed: number) {
  if (values.length === 0) return ''
  return values[Math.abs(seed) % values.length] ?? values[0]
}

/**
 * Generates a deterministic mock thread for each activity row. By deriving the
 * selection seed from row properties we keep the conversation stable per record,
 * which is useful for QA and design review snapshots.
 */
export function createConversationForActivity(
  row: ActivityCustomer,
): ActivityConversationMessage[] {
  const semesterSeed = row.semestre * 17
  const messageSeed = row.numeroDeMensajes * 7
  const baseSeed = row.id.length + semesterSeed + messageSeed

  const user1 = fillTemplate(pickBySeed(OPENERS, baseSeed), row)
  const user2 = fillTemplate(pickBySeed(FOCUSED_QUESTIONS, baseSeed + 1), row)
  const user3 = fillTemplate(
    pickBySeed(APPLICATION_QUESTIONS, baseSeed + 2),
    row,
  )
  const user4 = pickBySeed(FOLLOW_UP_QUESTIONS, baseSeed + 3)
  const careerEmotionPool = CAREER_EMOTION_PREFIXES[row.carrera] ?? EMOTIONAL_PREFIXES
  const emotionalPrefix = pickBySeed(careerEmotionPool, baseSeed + 4)

  return [
    {
      id: `${row.id}_u1`,
      role: 'user',
      text: `${emotionalPrefix} ${user1}`,
    },
    {
      id: `${row.id}_a1`,
      role: 'assistant',
      text: `Claro. En ${row.tema}, el subtema \"${row.subtema}\" se entiende mejor si separas definicion, procedimiento y validacion final.`,
    },
    {
      id: `${row.id}_u2`,
      role: 'user',
      text: user2,
    },
    {
      id: `${row.id}_a2`,
      role: 'assistant',
      text: `Explicacion corta:\n1) Identifica los datos del problema.\n2) Aplica la regla principal de ${row.subtema}.\n3) Verifica unidades y resultado.\n\nTip de estudio: conecta este paso con lo visto en semestre ${row.semestre}.`,
    },
    {
      id: `${row.id}_u3`,
      role: 'user',
      text: user3,
    },
    {
      id: `${row.id}_a3`,
      role: 'assistant',
      text: `Caso practico (${row.campus}): imagina un proyecto de ${row.carrera} donde debes tomar una decision usando ${row.subtema}. Primero comparas opciones, luego justificas con criterios medibles y finalmente documentas la conclusion.`,
    },
    {
      id: `${row.id}_u4`,
      role: 'user',
      text: user4,
    },
    {
      id: `${row.id}_a4`,
      role: 'assistant',
      text: `Perfecto. Aqui tienes una ruta rapida:\n- 5 min: repaso conceptual de ${row.tema}.\n- 10 min: ejercicios de ${row.subtema}.\n- 5 min: autoevaluacion y correccion de errores.`,
    },
  ]
}
