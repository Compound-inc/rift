export type ActivityCustomer = {
  id: string
  carrera: string
  semestre: number
  tema: string
  subtema: string
  fecha: Date
  campus: string
  numeroDeMensajes: number
}

type CarreraProfile = {
  /**
   * Relative volume of records to synthesize for each degree program.
   */
  baseWeight: number
  /**
   * Controls how activity moves as semesters increase. We use this to create
   * deterministic cohorts where some careers grow in AI usage while others drop.
   */
  semesterTrend: 'up' | 'down' | 'stable'
  /**
   * Weighted topic preferences to make each career look behaviorally distinct.
   */
  temaWeights: ReadonlyArray<{
    tema: keyof typeof TEMAS_CON_SUBTEMAS
    weight: number
  }>
}

const CARRERAS = [
  'Ingenieria en Software',
  'Administracion de Empresas',
  'Negocios Internacionales',
  'Finanzas',
  'Mercadotecnia',
  'Diseno Industrial',
  'Arquitectura',
  'Psicologia',
  'Derecho',
  'Ingenieria Civil',
] as const

const CARRERA_PROFILES: Record<(typeof CARRERAS)[number], CarreraProfile> = {
  'Ingenieria en Software': {
    baseWeight: 1.45,
    semesterTrend: 'up',
    temaWeights: [
      { tema: 'Programacion', weight: 0.52 },
      { tema: 'Matematicas', weight: 0.16 },
      { tema: 'Estadistica', weight: 0.14 },
      { tema: 'Emprendimiento', weight: 0.1 },
      { tema: 'Finanzas', weight: 0.08 },
    ],
  },
  'Administracion de Empresas': {
    baseWeight: 1.15,
    semesterTrend: 'up',
    temaWeights: [
      { tema: 'Negocios', weight: 0.46 },
      { tema: 'Emprendimiento', weight: 0.3 },
      { tema: 'Finanzas', weight: 0.16 },
      { tema: 'Estadistica', weight: 0.08 },
    ],
  },
  'Negocios Internacionales': {
    baseWeight: 1.1,
    semesterTrend: 'up',
    temaWeights: [
      { tema: 'Negocios', weight: 0.45 },
      { tema: 'Finanzas', weight: 0.23 },
      { tema: 'Emprendimiento', weight: 0.2 },
      { tema: 'Estadistica', weight: 0.12 },
    ],
  },
  Finanzas: {
    baseWeight: 1.05,
    semesterTrend: 'up',
    temaWeights: [
      { tema: 'Finanzas', weight: 0.58 },
      { tema: 'Estadistica', weight: 0.24 },
      { tema: 'Negocios', weight: 0.12 },
      { tema: 'Matematicas', weight: 0.06 },
    ],
  },
  Mercadotecnia: {
    baseWeight: 0.92,
    semesterTrend: 'down',
    temaWeights: [
      { tema: 'Negocios', weight: 0.5 },
      { tema: 'Emprendimiento', weight: 0.28 },
      { tema: 'Estadistica', weight: 0.12 },
      { tema: 'Finanzas', weight: 0.1 },
    ],
  },
  'Diseno Industrial': {
    baseWeight: 0.88,
    semesterTrend: 'stable',
    temaWeights: [
      { tema: 'Emprendimiento', weight: 0.34 },
      { tema: 'Negocios', weight: 0.32 },
      { tema: 'Matematicas', weight: 0.2 },
      { tema: 'Programacion', weight: 0.14 },
    ],
  },
  Arquitectura: {
    baseWeight: 0.96,
    semesterTrend: 'up',
    temaWeights: [
      { tema: 'Matematicas', weight: 0.38 },
      { tema: 'Negocios', weight: 0.24 },
      { tema: 'Estadistica', weight: 0.22 },
      { tema: 'Emprendimiento', weight: 0.16 },
    ],
  },
  Psicologia: {
    baseWeight: 0.84,
    semesterTrend: 'stable',
    temaWeights: [
      { tema: 'Estadistica', weight: 0.42 },
      { tema: 'Negocios', weight: 0.24 },
      { tema: 'Emprendimiento', weight: 0.2 },
      { tema: 'Matematicas', weight: 0.14 },
    ],
  },
  Derecho: {
    baseWeight: 0.98,
    semesterTrend: 'down',
    temaWeights: [
      { tema: 'Negocios', weight: 0.41 },
      { tema: 'Emprendimiento', weight: 0.25 },
      { tema: 'Finanzas', weight: 0.18 },
      { tema: 'Estadistica', weight: 0.16 },
    ],
  },
  'Ingenieria Civil': {
    baseWeight: 1.22,
    semesterTrend: 'up',
    temaWeights: [
      { tema: 'Matematicas', weight: 0.41 },
      { tema: 'Estadistica', weight: 0.28 },
      { tema: 'Finanzas', weight: 0.15 },
      { tema: 'Programacion', weight: 0.09 },
      { tema: 'Negocios', weight: 0.07 },
    ],
  },
}

const CAMPUS = [
  'Santa Fe',
] as const

const TEMAS_CON_SUBTEMAS: Record<string, readonly string[]> = {
  Matematicas: [
    'Integrales por sustitucion',
    'Derivadas parciales',
    'Series geometricas',
    'Matriz inversa',
    'Distribucion normal',
  ],
  Negocios: [
    'Modelo Canvas',
    'Analisis FODA',
    'Punto de equilibrio',
    'Segmentacion de clientes',
    'Cadena de valor',
  ],
  Emprendimiento: [
    'Validacion de idea',
    'Propuesta de valor',
    'Pitch para inversionistas',
    'MVP funcional',
    'Estrategia go-to-market',
  ],
  Programacion: [
    'Estructuras de datos',
    'Patrones de diseno',
    'Consultas SQL',
    'APIs REST',
    'Manejo de estado en React',
  ],
  Estadistica: [
    'Intervalos de confianza',
    'Prueba t de Student',
    'Regresion lineal',
    'Correlacion',
    'Muestreo aleatorio',
  ],
  Finanzas: [
    'Valor presente neto',
    'Flujo de caja',
    'Costo de capital',
    'Riesgo y rendimiento',
    'Analisis de razones financieras',
  ],
}

const TOTAL_ITEMS = 1200
const REFERENCE_TIME = new Date('2026-03-01T12:00:00.000Z').getTime()
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Simple seeded pseudo-random generator so mock rows stay stable on each load,
 * which keeps screenshots and QA checks consistent while still looking random.
 */
function createSeededRandom(seed: number) {
  let value = seed >>> 0
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0
    return value / 4294967296
  }
}

function pickOne<T>(values: readonly T[], random: () => number) {
  return values[Math.floor(random() * values.length)]
}

function pickWeightedValue<T>(
  values: readonly { value: T, weight: number }[],
  random: () => number,
) {
  const totalWeight = values.reduce((sum, item) => sum + item.weight, 0)
  const target = random() * totalWeight
  let accumulated = 0

  for (const item of values) {
    accumulated += item.weight
    if (target <= accumulated) return item.value
  }

  return values[values.length - 1]?.value ?? values[0]?.value
}

function semesterWeight(
  semester: number,
  trend: CarreraProfile['semesterTrend'],
) {
  if (trend === 'up') return Math.pow(semester, 1.6)
  if (trend === 'down') return Math.pow(11 - semester, 2.1)
  return 1 + Math.abs(semester - 5.5) * 0.12
}

function pickSemesterForCareer(
  profile: CarreraProfile,
  random: () => number,
) {
  return pickWeightedValue(
    Array.from({ length: 10 }, (_, index) => ({
      value: index + 1,
      weight: semesterWeight(index + 1, profile.semesterTrend),
    })),
    random,
  )
}

function pickTemaForCareer(
  profile: CarreraProfile,
  random: () => number,
): keyof typeof TEMAS_CON_SUBTEMAS {
  return pickWeightedValue(
    profile.temaWeights.map((entry) => ({
      value: entry.tema,
      weight: entry.weight,
    })),
    random,
  )
}

function computeMessageCount(
  semester: number,
  trend: CarreraProfile['semesterTrend'],
  random: () => number,
) {
  const noise = Math.floor(random() * 14)
  const base = 18 + noise

  if (trend === 'up') return base + semester * 8 + Math.floor(random() * 9)
  if (trend === 'down') return base + (11 - semester) * 7 + Math.floor(random() * 7)
  return base + 30 + Math.floor(Math.abs(semester - 5.5) * 3) + Math.floor(random() * 8)
}

/**
 * Generates activity rows in the requested schema:
 * carrera, semestre, tema, subtema, fecha, campus, numero de mensajes.
 */
function createActivityMockData(size: number, seed = 7): ActivityCustomer[] {
  const random = createSeededRandom(seed)
  const weightedCareers = CARRERAS.map((career) => ({
    value: career,
    weight: CARRERA_PROFILES[career].baseWeight,
  }))
  const records: ActivityCustomer[] = []

  for (let index = 0; index < size; index += 1) {
    const carrera = pickWeightedValue(weightedCareers, random)
    const profile = CARRERA_PROFILES[carrera]
    const semestre = pickSemesterForCareer(profile, random)
    const tema = pickTemaForCareer(profile, random)
    const subtema = pickOne(TEMAS_CON_SUBTEMAS[tema] ?? [], random)
    const daysAgo = Math.floor(random() * 240)

    records.push({
      id: `activity_${String(index + 1).padStart(4, '0')}`,
      carrera,
      semestre,
      tema,
      subtema,
      fecha: new Date(REFERENCE_TIME - daysAgo * DAY_MS),
      campus: pickOne(CAMPUS, random),
      numeroDeMensajes: computeMessageCount(
        semestre,
        profile.semesterTrend,
        random,
      ),
    })
  }

  return records.sort((left, right) => right.fecha.getTime() - left.fecha.getTime())
}

export const ACTIVITY_CUSTOMER_DATA: ActivityCustomer[] =
  createActivityMockData(TOTAL_ITEMS)
