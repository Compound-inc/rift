'use client'

import { useMemo, useState } from 'react'
import {
  TabbedTableCards,
  type TabbedTableCardDefinition,
} from '@rift/ui/tabbed-table-cards'
import { Filter } from 'lucide-react'
import { createConversationForActivity } from '../activity/activity-conversation-data'
import {
  ACTIVITY_CUSTOMER_DATA,
  type ActivityCustomer,
} from '../activity/activity-table-data'

type TipoIntencion =
  | 'Consulta factual'
  | 'Resolucion de problemas'
  | 'Lluvia de ideas'
  | 'Codigo y debug'
  | 'Planificacion'
  | 'Soporte emocional'

type NivelDificultad = 'Principiante' | 'Intermedio' | 'Avanzado'
type EtiquetaEmocion =
  | 'Frustracion'
  | 'Felicidad'
  | 'Enojo'
  | 'Estres'
  | 'Confusion'
  | 'Curiosidad'
  | 'Calma'

type SenalConversacion = {
  row: ActivityCustomer
  intencion: TipoIntencion
  dificultad: NivelDificultad
  emocion: EtiquetaEmocion
  modeloAI: string
}

type FilasTabla = ReadonlyArray<{
  key: string
  label: string
  count: number
}>

type TablaInsight = {
  columns: readonly string[]
  rows: ReadonlyArray<{
    id: string
    cells: readonly string[]
  }>
}

const TODOS = 'Todas las carreras'
const TOP_ROWS_LIMIT = 8
const MODELOS_AI = [
  'GPT-4.1 mini',
  'GPT-4.1',
  'Claude 3.7 Sonnet',
  'Gemini 2.0 Flash',
] as const

const PALABRAS_EMOCION: Record<EtiquetaEmocion, readonly string[]> = {
  Frustracion: ['frustrado', 'no me sale', 'bloqueado'],
  Felicidad: ['contento', 'feliz', 'avance'],
  Enojo: ['enojado', 'molesto', 'me enoja'],
  Estres: ['estresado', 'presion', 'urgente'],
  Confusion: ['confundido', 'no entiendo', 'duda'],
  Curiosidad: ['curiosidad', 'quiero entender', 'explorar'],
  Calma: ['tranquilo', 'voy bien', 'confirmar'],
}

/**
 * Convierte los conteos agrupados a un formato tabular ordenado para mostrar
 * en cada tarjeta con ranking estable.
 */
function toTopRows(counter: Map<string, number>, limit = TOP_ROWS_LIMIT): FilasTabla {
  return Array.from(counter.entries())
    .sort((left, right) => {
      if (left[1] !== right[1]) return right[1] - left[1]
      return left[0].localeCompare(right[0], 'es')
    })
    .slice(0, limit)
    .map(([label, count], index) => ({
      key: `${label}_${index}`,
      label,
      count,
    }))
}

/**
 * Construye la tabla base con conteo y porcentaje para mantener una estructura
 * uniforme entre tabs y facilitar comparaciones.
 */
function buildMetricTable(
  rows: FilasTabla,
  total: number,
  columns: readonly [string, string, string] = ['Dimension', 'Solicitudes', 'Porcentaje'],
): TablaInsight {
  return {
    columns,
    rows: rows.map((row) => ({
      id: row.key,
      cells: [
        row.label,
        String(row.count),
        `${((row.count / Math.max(total, 1)) * 100).toFixed(1)}%`,
      ],
    })),
  }
}

function pickBySeed(values: readonly string[], seed: number) {
  if (values.length === 0) return ''
  return values[Math.abs(seed) % values.length] ?? values[0]
}

/**
 * Deteccion de emocion por palabras clave sobre mensajes del usuario.
 * Es una heuristica intencional para mantener los datos mock deterministas.
 */
function detectarEmocion(userText: string): EtiquetaEmocion {
  const normalized = userText.toLowerCase()

  for (const [emocion, keywords] of Object.entries(PALABRAS_EMOCION)) {
    if (keywords.some((keyword) => normalized.includes(keyword))) {
      return emocion as EtiquetaEmocion
    }
  }

  return 'Curiosidad'
}

function detectarIntencion(
  userText: string,
  row: ActivityCustomer,
): TipoIntencion {
  const normalized = userText.toLowerCase()

  if (
    normalized.includes('ejemplo aplicado') ||
    normalized.includes('caso practico')
  ) {
    return 'Resolucion de problemas'
  }
  if (normalized.includes('ejercicios') || normalized.includes('mini guia')) {
    return 'Planificacion'
  }
  if (
    row.tema === 'Programacion' ||
    normalized.includes('api') ||
    normalized.includes('sql') ||
    normalized.includes('debug')
  ) {
    return 'Codigo y debug'
  }
  if (
    row.tema === 'Emprendimiento' ||
    normalized.includes('idea') ||
    normalized.includes('propuesta')
  ) {
    return 'Lluvia de ideas'
  }
  if (
    normalized.includes('frustrado') ||
    normalized.includes('estresado') ||
    normalized.includes('confundido')
  ) {
    return 'Soporte emocional'
  }
  return 'Consulta factual'
}

function detectarDificultad(row: ActivityCustomer): NivelDificultad {
  if (row.semestre <= 3) return 'Principiante'
  if (row.semestre <= 7) return 'Intermedio'
  return 'Avanzado'
}

function deriveSignals(data: readonly ActivityCustomer[]): SenalConversacion[] {
  return data.map((row) => {
    const userText = createConversationForActivity(row)
      .filter((message) => message.role === 'user')
      .map((message) => message.text)
      .join(' ')

    const seed = row.id.length + row.numeroDeMensajes * 3 + row.semestre * 11

    return {
      row,
      intencion: detectarIntencion(userText, row),
      dificultad: detectarDificultad(row),
      emocion: detectarEmocion(userText),
      modeloAI: pickBySeed(MODELOS_AI, seed),
    }
  })
}

/**
 * Tablas secundarias del dashboard Insight con analitica de solicitudes AI.
 * Incluye un filtro global por carrera para poder inspeccionar segmentos
 * concretos (por ejemplo: Ingenieria Civil).
 */
export function InsightRequestTables() {
  const [carreraSeleccionada, setCarreraSeleccionada] = useState<string>(TODOS)
  const [semestreSeleccionado, setSemestreSeleccionado] = useState<string>('Todos')

  const carreras = useMemo(
    () =>
      Array.from(new Set(ACTIVITY_CUSTOMER_DATA.map((row) => row.carrera))).sort(
        (left, right) => left.localeCompare(right, 'es'),
      ),
    [],
  )

  const cards = useMemo(() => {
    const rowsPorCarrera =
      carreraSeleccionada === TODOS
        ? ACTIVITY_CUSTOMER_DATA
        : ACTIVITY_CUSTOMER_DATA.filter(
            (row) => row.carrera.trim() === carreraSeleccionada.trim(),
          )

    const rowsFiltradas =
      semestreSeleccionado === 'Todos'
        ? rowsPorCarrera
        : rowsPorCarrera.filter(
            (row) => String(row.semestre) === semestreSeleccionado,
          )

    const signals = deriveSignals(rowsFiltradas)
    const totalSolicitudes = signals.length

    const solicitudesPorCarrera = toTopRows(
      groupCount(signals, (item) => item.row.carrera),
    )
    const solicitudesPorCarreraAvanzado = toTopRows(
      groupCount(
        signals.filter((item) => item.dificultad === 'Avanzado'),
        (item) => item.row.carrera,
      ),
    )
    const solicitudesPorCarreraPrincipiante = toTopRows(
      groupCount(
        signals.filter((item) => item.dificultad === 'Principiante'),
        (item) => item.row.carrera,
      ),
    )

    const temasMasConsultados = toTopRows(
      groupCount(signals, (item) => item.row.tema),
    )
    const subtemasMasConsultados = toTopRows(
      groupCount(signals, (item) => item.row.subtema),
    )
    const temasRecientes = toTopRows(
      groupCount(
        signals.filter((item) => item.row.fecha.getTime() >= cutoffDate(90)),
        (item) => item.row.tema,
      ),
    )
    const subtemasSemestreAlto = toTopRows(
      groupCount(
        signals.filter((item) => item.row.semestre >= 7),
        (item) => item.row.subtema,
      ),
    )

    const intencionesGeneral = toTopRows(
      groupCount(signals, (item) => item.intencion),
    )
    const intencionesPorDificultad = toTopRows(
      groupCount(signals, (item) => `${item.intencion} · ${item.dificultad}`),
    )
    const intencionesPorModelo = toTopRows(
      groupCount(signals, (item) => `${item.modeloAI} · ${item.intencion}`),
    )
    const traficoModelos = toTopRows(groupCount(signals, (item) => item.modeloAI))

    const emocionPorCarrera = toTopRows(
      groupCount(signals, (item) => `${item.row.carrera} · ${item.emocion}`),
      10,
    )
    const resumenEmocion = toTopRows(groupCount(signals, (item) => item.emocion))
    const emocionesIntensas = toTopRows(
      groupCount(
        signals.filter((item) =>
          ['Frustracion', 'Enojo', 'Estres'].includes(item.emocion),
        ),
        (item) => `${item.row.carrera} · ${item.emocion}`,
      ),
      10,
    )
    const emocionesPositivas = toTopRows(
      groupCount(
        signals.filter((item) =>
          ['Felicidad', 'Calma', 'Curiosidad'].includes(item.emocion),
        ),
        (item) => `${item.row.carrera} · ${item.emocion}`,
      ),
      10,
    )

    const tableMapByCard: Record<string, Record<string, TablaInsight>> = {
      'solicitudes-por-carrera': {
        'Total de solicitudes::Todas': buildMetricTable(
          solicitudesPorCarrera,
          totalSolicitudes,
          ['Carrera', 'Solicitudes totales', 'Porcentaje'],
        ),
        'Total de solicitudes::Avanzado': buildMetricTable(
          solicitudesPorCarreraAvanzado,
          solicitudesPorCarreraAvanzado.reduce((sum, row) => sum + row.count, 0),
          ['Carrera', 'Solicitudes avanzadas', 'Porcentaje'],
        ),
        'Total de solicitudes::Principiante': buildMetricTable(
          solicitudesPorCarreraPrincipiante,
          solicitudesPorCarreraPrincipiante.reduce((sum, row) => sum + row.count, 0),
          ['Carrera', 'Solicitudes de principiantes', 'Porcentaje'],
        ),
        'Nivel de dificultad::Todas': buildMetricTable(
          toTopRows(groupCount(signals, (item) => item.dificultad)),
          totalSolicitudes,
          ['Nivel', 'Solicitudes', 'Porcentaje'],
        ),
        'Nivel de dificultad::Avanzado': buildMetricTable(
          toTopRows(
            groupCount(
              signals.filter((item) => item.dificultad === 'Avanzado'),
              (item) => item.row.carrera,
            ),
          ),
          solicitudesPorCarreraAvanzado.reduce((sum, row) => sum + row.count, 0),
          ['Carrera', 'Solicitudes avanzadas', 'Porcentaje'],
        ),
        'Nivel de dificultad::Principiante': buildMetricTable(
          toTopRows(
            groupCount(
              signals.filter((item) => item.dificultad === 'Principiante'),
              (item) => item.row.carrera,
            ),
          ),
          solicitudesPorCarreraPrincipiante.reduce((sum, row) => sum + row.count, 0),
          ['Carrera', 'Solicitudes de principiantes', 'Porcentaje'],
        ),
      },
      'materias-mas-preguntadas': {
        'Tema mas preguntado::General': buildMetricTable(
          temasMasConsultados,
          totalSolicitudes,
          ['Tema', 'Solicitudes', 'Porcentaje'],
        ),
        'Tema mas preguntado::Recientes 90d': buildMetricTable(
          temasRecientes,
          Math.max(temasRecientes.reduce((sum, row) => sum + row.count, 0), 1),
          ['Tema', 'Solicitudes recientes', 'Porcentaje'],
        ),
        'Tema mas preguntado::Semestre alto': buildMetricTable(
          toTopRows(
            groupCount(
              signals.filter((item) => item.row.semestre >= 7),
              (item) => item.row.tema,
            ),
          ),
          Math.max(signals.filter((item) => item.row.semestre >= 7).length, 1),
          ['Tema', 'Solicitudes semestre >= 7', 'Porcentaje'],
        ),
        'Subtema mas preguntado::General': buildMetricTable(
          subtemasMasConsultados,
          totalSolicitudes,
          ['Subtema', 'Solicitudes', 'Porcentaje'],
        ),
        'Subtema mas preguntado::Recientes 90d': buildMetricTable(
          toTopRows(
            groupCount(
              signals.filter((item) => item.row.fecha.getTime() >= cutoffDate(90)),
              (item) => item.row.subtema,
            ),
          ),
          Math.max(
            signals.filter((item) => item.row.fecha.getTime() >= cutoffDate(90)).length,
            1,
          ),
          ['Subtema', 'Solicitudes recientes', 'Porcentaje'],
        ),
        'Subtema mas preguntado::Semestre alto': buildMetricTable(
          subtemasSemestreAlto,
          Math.max(subtemasSemestreAlto.reduce((sum, row) => sum + row.count, 0), 1),
          ['Subtema', 'Solicitudes semestre >= 7', 'Porcentaje'],
        ),
      },
      'intencion-de-mensaje': {
        'Tipo de intencion::General': buildMetricTable(
          intencionesGeneral,
          totalSolicitudes,
          ['Tipo de intencion', 'Solicitudes', 'Porcentaje'],
        ),
        'Tipo de intencion::Por dificultad': buildMetricTable(
          intencionesPorDificultad,
          totalSolicitudes,
          ['Intencion + nivel', 'Solicitudes', 'Porcentaje'],
        ),
        'Tipo de intencion::Por modelo AI': buildMetricTable(
          intencionesPorModelo,
          totalSolicitudes,
          ['Modelo + intencion', 'Solicitudes', 'Porcentaje'],
        ),
        'Uso de modelo AI::General': buildMetricTable(
          traficoModelos,
          totalSolicitudes,
          ['Modelo AI', 'Solicitudes', 'Porcentaje'],
        ),
        'Uso de modelo AI::Por dificultad': buildMetricTable(
          toTopRows(
            groupCount(signals, (item) => `${item.modeloAI} · ${item.dificultad}`),
          ),
          totalSolicitudes,
          ['Modelo + nivel', 'Solicitudes', 'Porcentaje'],
        ),
        'Uso de modelo AI::Por modelo AI': buildMetricTable(
          traficoModelos,
          totalSolicitudes,
          ['Modelo AI', 'Solicitudes', 'Porcentaje'],
        ),
      },
      'emocion-por-carrera': {
        'Emocion por carrera::General': buildMetricTable(
          emocionPorCarrera,
          totalSolicitudes,
          ['Carrera + emocion', 'Solicitudes', 'Porcentaje'],
        ),
        'Emocion por carrera::Alta intensidad': buildMetricTable(
          emocionesIntensas,
          Math.max(emocionesIntensas.reduce((sum, row) => sum + row.count, 0), 1),
          ['Carrera + emocion', 'Solicitudes', 'Porcentaje'],
        ),
        'Emocion por carrera::Positivas': buildMetricTable(
          emocionesPositivas,
          Math.max(emocionesPositivas.reduce((sum, row) => sum + row.count, 0), 1),
          ['Carrera + emocion', 'Solicitudes', 'Porcentaje'],
        ),
        'Resumen de emocion::General': buildMetricTable(
          resumenEmocion,
          totalSolicitudes,
          ['Emocion', 'Solicitudes', 'Porcentaje'],
        ),
        'Resumen de emocion::Alta intensidad': buildMetricTable(
          toTopRows(
            groupCount(
              signals.filter((item) =>
                ['Frustracion', 'Enojo', 'Estres'].includes(item.emocion),
              ),
              (item) => item.emocion,
            ),
          ),
          Math.max(
            signals.filter((item) =>
              ['Frustracion', 'Enojo', 'Estres'].includes(item.emocion),
            ).length,
            1,
          ),
          ['Emocion', 'Solicitudes', 'Porcentaje'],
        ),
        'Resumen de emocion::Positivas': buildMetricTable(
          toTopRows(
            groupCount(
              signals.filter((item) =>
                ['Felicidad', 'Calma', 'Curiosidad'].includes(item.emocion),
              ),
              (item) => item.emocion,
            ),
          ),
          Math.max(
            signals.filter((item) =>
              ['Felicidad', 'Calma', 'Curiosidad'].includes(item.emocion),
            ).length,
            1,
          ),
          ['Emocion', 'Solicitudes', 'Porcentaje'],
        ),
      },
    }

    const cards: TabbedTableCardDefinition[] = [
      {
        id: 'solicitudes-por-carrera',
        titleTabs: ['Total de solicitudes', 'Nivel de dificultad'],
        filterTabs: ['Todas', 'Avanzado', 'Principiante'],
        getTableData: ({ activeTitleTab, activeFilterTab }) =>
          tableMapByCard['solicitudes-por-carrera'][
            `${activeTitleTab}::${activeFilterTab}`
          ],
      },
      {
        id: 'materias-mas-preguntadas',
        titleTabs: ['Tema mas preguntado', 'Subtema mas preguntado'],
        filterTabs: ['General', 'Recientes 90d', 'Semestre alto'],
        getTableData: ({ activeTitleTab, activeFilterTab }) =>
          tableMapByCard['materias-mas-preguntadas'][
            `${activeTitleTab}::${activeFilterTab}`
          ],
      },
      {
        id: 'intencion-de-mensaje',
        titleTabs: ['Tipo de intencion', 'Uso de modelo AI'],
        filterTabs: ['General', 'Por dificultad', 'Por modelo AI'],
        getTableData: ({ activeTitleTab, activeFilterTab }) =>
          tableMapByCard['intencion-de-mensaje'][
            `${activeTitleTab}::${activeFilterTab}`
          ],
      },
      {
        id: 'emocion-por-carrera',
        titleTabs: ['Emocion por carrera', 'Resumen de emocion'],
        filterTabs: ['General', 'Alta intensidad', 'Positivas'],
        getTableData: ({ activeTitleTab, activeFilterTab }) =>
          tableMapByCard['emocion-por-carrera'][
            `${activeTitleTab}::${activeFilterTab}`
          ],
      },
    ]

    const resumen = buildInsightSummary({
      allRows: ACTIVITY_CUSTOMER_DATA,
      filteredRows: rowsFiltradas,
      carreraSeleccionada,
      semestreSeleccionado,
    })

    return { cards, totalSolicitudes, resumen }
  }, [carreraSeleccionada, semestreSeleccionado])

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-2 rounded-lg border border-border-default bg-bg-default px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2 text-sm text-content-muted">
          <Filter className="h-4 w-4" />
          <span>Filtros globales</span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor="insight-carrera-filter" className="text-xs text-content-muted">
              Carrera
            </label>
            <select
              id="insight-carrera-filter"
              value={carreraSeleccionada}
              onChange={(event) => setCarreraSeleccionada(event.target.value)}
              className="h-9 rounded-md border border-border-default bg-bg-default px-3 text-sm text-content-emphasis"
            >
              <option value={TODOS}>{TODOS}</option>
              {carreras.map((carrera) => (
                <option key={carrera} value={carrera}>
                  {carrera}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="insight-semestre-filter" className="text-xs text-content-muted">
              Semestre
            </label>
            <select
              id="insight-semestre-filter"
              value={semestreSeleccionado}
              onChange={(event) => setSemestreSeleccionado(event.target.value)}
              className="h-9 rounded-md border border-border-default bg-bg-default px-3 text-sm text-content-emphasis"
            >
              <option value="Todos">Todos</option>
              {Array.from({ length: 10 }, (_, index) => (
                <option key={index + 1} value={String(index + 1)}>
                  {index + 1}
                </option>
              ))}
            </select>
          </div>
          <span className="text-xs text-content-muted">
            {cards.totalSolicitudes} solicitudes
          </span>
        </div>
      </div>

      <div className="rounded-lg border border-border-default bg-bg-muted px-4 py-3">
        <h3 className="text-sm font-medium text-content-emphasis">
          Resumen de tendencias
        </h3>
        <p className="mt-1 text-sm text-content-default">{cards.resumen.primary}</p>
        <p className="mt-1 text-sm text-content-default">{cards.resumen.secondary}</p>
      </div>

      <TabbedTableCards
        cards={cards.cards}
        emptyStateText="No hay datos para los filtros seleccionados"
      />
    </section>
  )
}

function groupCount<T>(items: readonly T[], keySelector: (item: T) => string) {
  const map = new Map<string, number>()
  for (const item of items) {
    const key = keySelector(item)
    map.set(key, (map.get(key) ?? 0) + 1)
  }
  return map
}

function cutoffDate(daysAgo: number) {
  const dayMs = 24 * 60 * 60 * 1000
  return Date.now() - daysAgo * dayMs
}

function buildInsightSummary({
  allRows,
  filteredRows,
  carreraSeleccionada,
  semestreSeleccionado,
}: {
  allRows: readonly ActivityCustomer[]
  filteredRows: readonly ActivityCustomer[]
  carreraSeleccionada: string
  semestreSeleccionado: string
}) {
  const referenceRows =
    carreraSeleccionada === TODOS
      ? allRows
      : allRows.filter((row) => row.carrera.trim() === carreraSeleccionada.trim())
  const groupedBySemesterAll = groupCount(referenceRows, (row) => String(row.semestre))
  const lowBand = sumBand(groupedBySemesterAll, [1, 2, 3])
  const highBand = sumBand(groupedBySemesterAll, [8, 9, 10])
  const growthPct = percentageDelta(highBand, lowBand)

  const allCareers = Array.from(new Set(allRows.map((row) => row.carrera)))
  const downwardCareer = allCareers
    .map((career) => {
      const careerRows = allRows.filter((row) => row.carrera === career)
      const bySemester = groupCount(careerRows, (row) => String(row.semestre))
      const low = sumBand(bySemester, [1, 2, 3])
      const high = sumBand(bySemester, [8, 9, 10])
      const ratio = high / Math.max(low, 1)
      return { career, ratio, low, high }
    })
    .sort((left, right) => left.ratio - right.ratio)[0]

  const emotionSignals = deriveSignals(filteredRows)
  const topEmotion = toTopRows(groupCount(emotionSignals, (item) => item.emocion), 1)[0]
  const topIntent = toTopRows(groupCount(emotionSignals, (item) => item.intencion), 1)[0]

  const contextoCarrera = carreraSeleccionada === TODOS ? 'la universidad' : carreraSeleccionada
  const primary =
    semestreSeleccionado === 'Todos'
      ? `Tendencia detectada en ${contextoCarrera}: los semestres altos (8-10) registran ${Math.abs(growthPct).toFixed(1)}% ${growthPct >= 0 ? 'mas' : 'menos'} uso de IA frente a los semestres iniciales (1-3).`
      : `Tendencia historica en ${contextoCarrera}: aun filtrando el semestre ${semestreSeleccionado}, el bloque 8-10 registra ${Math.abs(growthPct).toFixed(1)}% ${growthPct >= 0 ? 'mas' : 'menos'} uso de IA que el bloque 1-3.`

  const secondary = downwardCareer
    ? `Caso contrastante: ${downwardCareer.career} muestra caida progresiva de uso (de ${downwardCareer.low} a ${downwardCareer.high} solicitudes entre los bloques 1-3 y 8-10). En el filtro actual predomina la emocion "${topEmotion?.label ?? 'Curiosidad'}" y la intencion "${topIntent?.label ?? 'Consulta factual'}".`
    : `En el filtro actual predomina la emocion "${topEmotion?.label ?? 'Curiosidad'}" y la intencion "${topIntent?.label ?? 'Consulta factual'}".`

  return { primary, secondary }
}

function sumBand(counter: Map<string, number>, semesters: number[]) {
  return semesters.reduce((sum, semester) => sum + (counter.get(String(semester)) ?? 0), 0)
}

function percentageDelta(current: number, baseline: number) {
  return ((current - baseline) / Math.max(baseline, 1)) * 100
}
