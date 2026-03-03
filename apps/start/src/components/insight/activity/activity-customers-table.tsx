'use client'

import { useEffect, useMemo, useState } from 'react'
import { Button } from '@rift/ui/button'
import { FilterableDataTable } from '@rift/ui/filterable-data-table'
import {
  ACTIVITY_CUSTOMER_DATA,
  type ActivityCustomer,
} from './activity-table-data'
import { ActivityConversationView } from './activity-conversation-view'
import { getActivityDerivedSignals } from './activity-row-signals'

type FilterKey =
  | 'carrera'
  | 'tema'
  | 'campus'
  | 'semestre'
  | 'emocion'
  | 'dificultad'
type SortKey = 'fecha' | 'numeroDeMensajes' | 'semestre'

/**
 * Reuses the existing shared FilterableDataTable while adapting the domain model
 * to educational AI activity records.
 */
export function ActivityCustomersTable({
  data = ACTIVITY_CUSTOMER_DATA,
  onPreviewChange,
}: {
  data?: ActivityCustomer[]
  onPreviewChange?: (isPreviewOpen: boolean) => void
}) {
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null)
  const selectedActivity = useMemo(
    () =>
      selectedActivityId
        ? data.find((row) => row.id === selectedActivityId) ?? null
        : null,
    [data, selectedActivityId],
  )

  /**
   * Inform parent layout when preview mode toggles so page-level headers can be
   * hidden while displaying a thread-like activity conversation.
   */
  useEffect(() => {
    onPreviewChange?.(selectedActivity != null)
  }, [onPreviewChange, selectedActivity])

  const filters = useMemo(
    () => [
      {
        key: 'carrera' as const,
        label: 'Carrera',
        options: unique(data.map((row) => row.carrera)).map((carrera) => ({
          value: carrera,
          label: carrera,
        })),
        matches: (row: ActivityCustomer, value: string) => row.carrera === value,
      },
      {
        key: 'tema' as const,
        label: 'Tema',
        options: unique(data.map((row) => row.tema)).map((tema) => ({
          value: tema,
          label: tema,
        })),
        matches: (row: ActivityCustomer, value: string) => row.tema === value,
      },
      {
        key: 'campus' as const,
        label: 'Campus',
        options: unique(data.map((row) => row.campus)).map((campus) => ({
          value: campus,
          label: campus,
        })),
        matches: (row: ActivityCustomer, value: string) => row.campus === value,
      },
      {
        key: 'semestre' as const,
        label: 'Semestre',
        options: unique(data.map((row) => String(row.semestre))).map(
          (semestre) => ({
            value: semestre,
            label: semestre,
          }),
        ),
        matches: (row: ActivityCustomer, value: string) =>
          String(row.semestre) === value,
      },
      {
        key: 'emocion' as const,
        label: 'Emocion',
        options: unique(
          data.map((row) => getActivityDerivedSignals(row).emotion),
        ).map((emotion) => ({
          value: emotion,
          label: emotion,
        })),
        matches: (row: ActivityCustomer, value: string) =>
          getActivityDerivedSignals(row).emotion === value,
      },
      {
        key: 'dificultad' as const,
        label: 'Dificultad',
        options: unique(
          data.map((row) => getActivityDerivedSignals(row).difficulty),
        ).map((difficulty) => ({
          value: difficulty,
          label: difficulty,
        })),
        matches: (row: ActivityCustomer, value: string) =>
          getActivityDerivedSignals(row).difficulty === value,
      },
    ],
    [data],
  )

  const sorting = useMemo(
    () => [
      {
        key: 'fecha' as const,
        compare: (left: ActivityCustomer, right: ActivityCustomer) =>
          compareNumber(left.fecha.getTime(), right.fecha.getTime()),
      },
      {
        key: 'numeroDeMensajes' as const,
        compare: (left: ActivityCustomer, right: ActivityCustomer) =>
          compareNumber(left.numeroDeMensajes, right.numeroDeMensajes),
      },
      {
        key: 'semestre' as const,
        compare: (left: ActivityCustomer, right: ActivityCustomer) =>
          compareNumber(left.semestre, right.semestre),
      },
    ],
    [],
  )

  const columns = useMemo(
    () => [
      {
        id: 'carrera',
        header: 'Carrera',
        cell: (row: ActivityCustomer) => (
          <OpenConversationCell
            value={row.carrera}
            onOpen={() => setSelectedActivityId(row.id)}
            emphasized
          />
        ),
      },
      {
        id: 'semestre',
        header: 'Semestre',
        sortableKey: 'semestre' as const,
        cell: (row: ActivityCustomer) => (
          <OpenConversationCell
            value={String(row.semestre)}
            onOpen={() => setSelectedActivityId(row.id)}
          />
        ),
      },
      {
        id: 'tema',
        header: 'Tema',
        cell: (row: ActivityCustomer) => (
          <OpenConversationCell
            value={row.tema}
            onOpen={() => setSelectedActivityId(row.id)}
          />
        ),
      },
      {
        id: 'subtema',
        header: 'Subtema',
        cell: (row: ActivityCustomer) => (
          <OpenConversationCell
            value={row.subtema}
            onOpen={() => setSelectedActivityId(row.id)}
          />
        ),
      },
      {
        id: 'fecha',
        header: 'Fecha',
        sortableKey: 'fecha' as const,
        cell: (row: ActivityCustomer) => (
          <OpenConversationCell
            value={formatDateShort(row.fecha)}
            onOpen={() => setSelectedActivityId(row.id)}
          />
        ),
      },
      {
        id: 'campus',
        header: 'Campus',
        cell: (row: ActivityCustomer) => (
          <OpenConversationCell
            value={row.campus}
            onOpen={() => setSelectedActivityId(row.id)}
          />
        ),
      },
      {
        id: 'numeroDeMensajes',
        header: 'Numero de mensajes',
        sortableKey: 'numeroDeMensajes' as const,
        cell: (row: ActivityCustomer) => (
          <OpenConversationCell
            value={String(row.numeroDeMensajes)}
            onOpen={() => setSelectedActivityId(row.id)}
          />
        ),
      },
      {
        id: 'emocion',
        header: 'Emocion',
        cell: (row: ActivityCustomer) => (
          <OpenConversationCell
            value={getActivityDerivedSignals(row).emotion}
            onOpen={() => setSelectedActivityId(row.id)}
          />
        ),
      },
      {
        id: 'dificultad',
        header: 'Dificultad',
        cell: (row: ActivityCustomer) => (
          <OpenConversationCell
            value={getActivityDerivedSignals(row).difficulty}
            onOpen={() => setSelectedActivityId(row.id)}
          />
        ),
      },
      {
        id: 'acciones',
        header: 'Acciones',
        headerClassName: 'w-[140px] text-right',
        cellClassName: 'text-right',
        cell: (row: ActivityCustomer) => (
          <Button
            type="button"
            variant="ghost"
            className="h-8 px-2 text-xs"
            onClick={() => setSelectedActivityId(row.id)}
          >
            Ver conversacion
          </Button>
        ),
      },
    ],
    [],
  )

  if (selectedActivity) {
    return (
      <ActivityConversationView
        row={selectedActivity}
        onBack={() => setSelectedActivityId(null)}
      />
    )
  }

  return (
    <FilterableDataTable<ActivityCustomer, FilterKey, SortKey>
      data={data}
      columns={columns}
      filters={filters}
      sorting={sorting}
      getRowId={(row) => row.id}
      initialFilterKey="tema"
      initialSortKey="fecha"
      initialSortOrder="desc"
      searchPlaceholder="Buscar por carrera, tema o subtema"
      searchPredicate={(row, normalizedSearch) =>
        [
          row.carrera,
          row.tema,
          row.subtema,
          row.campus,
          getActivityDerivedSignals(row).emotion,
          getActivityDerivedSignals(row).difficulty,
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedSearch)
      }
      emptyStateTitle="Sin actividad registrada"
      emptyStateDescription="Todavia no hay actividad de preguntas al AI para mostrar."
      filteredEmptyStateTitle="Sin resultados"
      filteredEmptyStateDescription="No hay registros para los filtros seleccionados. Ajusta los filtros para continuar."
      initialPageSize={50}
      pageSizeOptions={[50]}
    />
  )
}

function formatDateShort(value: Date) {
  return new Intl.DateTimeFormat('es-MX', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(value)
}

function compareNumber(left: number, right: number) {
  return left > right ? 1 : left < right ? -1 : 0
}

function unique(values: string[]) {
  return Array.from(new Set(values))
}

function OpenConversationCell({
  value,
  onOpen,
  emphasized = false,
}: {
  value: string
  onOpen: () => void
  emphasized?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`w-full truncate text-left underline-offset-2 hover:underline ${
        emphasized ? 'font-medium text-content-emphasis' : ''
      }`}
    >
      {value}
    </button>
  )
}
