import {
  FilePlus2,
  FileSpreadsheet,
  FileUp,
  PackageSearch,
  Printer,
  TriangleAlert,
} from 'lucide-react';
import { type ChangeEvent, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, api } from '../../api/client';
import { useAction, useProducts, useStockStatus, useWarehouses } from '../../api/hooks';
import type { Product, StockStatus } from '../../api/types';
import { useAccess } from '../../app/access';
import { useSession } from '../../auth/session';
import { Dialog } from '../../components/dialog';
import {
  DocumentToolbar,
  downloadExcel,
  FilterBar,
  FilterField,
  type QueryColumn,
  QueryGrid,
  useWorkTab,
} from '../../components/erp';
import { readFirstSheet } from '../../components/erp/xlsx-read';
import { EntityLink } from '../../components/links';
import { Qty } from '../../components/qty';
import { Chip } from '../../components/status';
import { Button, cn, QueryView } from '../../components/ui';
import { formatDecimal, unitLabel } from '../../lib/format';
import {
  ConfirmDialog,
  csvQty,
  INPUT,
  QtyTotal,
  QueryPanel,
  ScreenTitle,
  SELECT,
  useUrlFilters,
} from './erp-kit';

const FILTERS = { tipo: '', bodega: '', q: '', alertas: '' };

const ZERO = (unit: string) => ({ quantity: '0', unit });

/** Stock of one warehouse for a product (zero when it never moved there). */
const inWarehouse = (row: StockStatus, code: string) =>
  row.byWarehouse.find((warehouse) => warehouse.warehouseCode === code)?.onHand ?? ZERO(row.unit);

/**
 * Stock consultation: physical stock per warehouse, what confirmed orders committed and the projected
 * balance. Enter opens the product's kardex.
 */
export function InventoryPage() {
  useWorkTab('Existencias');
  const navigate = useNavigate();
  const { can } = useSession();
  const { has } = useAccess();
  const warehouses = useWarehouses();
  const filters = useUrlFilters(FILTERS);
  const { tipo, bodega, q, alertas } = filters.applied;
  const status = useStockStatus({ type: tipo || undefined, q: q.trim() || undefined });
  const [loading, setLoading] = useState(false);

  const rows = useMemo(
    () =>
      (status.data ?? []).filter(
        (row) =>
          (!alertas || row.oversold || row.negativeOnHand) &&
          (!bodega || row.byWarehouse.some((warehouse) => warehouse.warehouseCode === bodega)),
      ),
    [status.data, alertas, bodega],
  );
  const codes = useMemo(
    () =>
      (warehouses.data ?? []).map((warehouse) => ({ code: warehouse.code, name: warehouse.name })),
    [warehouses.data],
  );

  const columns: QueryColumn<StockStatus>[] = [
    {
      key: 'code',
      header: 'Código',
      sort: (row) => row.code,
      csv: (row) => row.code,
      render: (row) => <span className="tabular-nums">{row.code}</span>,
    },
    {
      key: 'name',
      header: 'Descripción',
      sort: (row) => row.name,
      csv: (row) => row.name,
      render: (row) => (
        <EntityLink to="product" id={row.productId}>
          {row.name}
        </EntityLink>
      ),
    },
    {
      key: 'type',
      header: 'Tipo',
      hideOnMobile: true,
      sort: (row) => row.typeLabel,
      csv: (row) => row.typeLabel,
      render: (row) => <span className="text-ink-2">{row.typeLabel}</span>,
    },
    {
      key: 'unit',
      header: 'Und',
      hideOnMobile: true,
      csv: (row) => unitLabel(row.unit),
      render: (row) => <span className="text-ink-2">{unitLabel(row.unit)}</span>,
    },
    ...codes.map((warehouse): QueryColumn<StockStatus> => ({
      key: `w-${warehouse.code}`,
      header: warehouse.name,
      align: 'right',
      sort: (row) => Number(inWarehouse(row, warehouse.code).quantity),
      csv: (row) => csvQty(inWarehouse(row, warehouse.code)),
      render: (row) => <Qty value={inWarehouse(row, warehouse.code)} dimZero />,
      total: (list) => <QtyTotal values={list.map((row) => inWarehouse(row, warehouse.code))} />,
    })),
    {
      key: 'onHand',
      header: 'Físico',
      align: 'right',
      sort: (row) => Number(row.onHand.quantity),
      csv: (row) => csvQty(row.onHand),
      render: (row) => <Qty value={row.onHand} emphasis />,
      total: (list) => <QtyTotal values={list.map((row) => row.onHand)} />,
    },
    {
      key: 'committed',
      header: 'Comprometido',
      align: 'right',
      sort: (row) => Number(row.committed.quantity),
      csv: (row) => csvQty(row.committed),
      render: (row) => <Qty value={row.committed} dimZero />,
      total: (list) => <QtyTotal values={list.map((row) => row.committed)} />,
    },
    {
      key: 'projected',
      header: 'Proyectado',
      align: 'right',
      sort: (row) => Number(row.projected.quantity),
      csv: (row) => csvQty(row.projected),
      render: (row) => <Qty value={row.projected} emphasis />,
      total: (list) => <QtyTotal values={list.map((row) => row.projected)} />,
    },
    {
      key: 'alerts',
      header: 'Alertas',
      sort: (row) => (row.oversold ? 0 : row.negativeOnHand ? 1 : 2),
      csv: (row) =>
        [row.oversold ? 'Sobrevendido' : '', row.negativeOnHand ? 'Físico negativo' : '']
          .filter(Boolean)
          .join(', '),
      render: (row) =>
        row.oversold || row.negativeOnHand ? (
          <span className="flex flex-wrap gap-1">
            {row.oversold ? (
              <Chip tone="critical" icon={TriangleAlert}>
                Sobrevendido
              </Chip>
            ) : null}
            {row.negativeOnHand ? (
              <Chip tone="warning" icon={TriangleAlert}>
                Físico negativo
              </Chip>
            ) : null}
          </span>
        ) : (
          <span className="text-ink-3">—</span>
        ),
      total: (list) => {
        const flagged = list.filter((row) => row.oversold || row.negativeOnHand).length;
        return flagged > 0 ? `${String(flagged)} con alerta` : null;
      },
    },
  ];

  return (
    <>
      <DocumentToolbar
        actions={[
          {
            label: 'Ajustes, traslados y mermas',
            icon: FilePlus2,
            to: '/inventario/documentos',
            hidden: !has('inventoryDocs'),
          },
          {
            label: 'Kárdex',
            icon: PackageSearch,
            to: '/inventario/kardex',
            hidden: !has('kardex'),
          },
          {
            label: 'Carga inicial',
            icon: FileUp,
            hidden: !can('inventory:initial-load'),
            onClick: () => {
              setLoading(true);
            },
          },
          {
            label: 'Imprimir',
            icon: Printer,
            shortcut: 'Ctrl+P',
            onClick: () => {
              window.print();
            },
          },
        ]}
      />
      <ScreenTitle
        title="Existencias"
        subtitle="Físico por bodega, lo comprometido en pedidos sin despachar y el proyectado (físico − comprometido). Enter abre el kárdex del producto."
      />
      <QueryPanel
        filters={
          <FilterBar
            onSubmit={() => {
              filters.apply();
            }}
          >
            <FilterField label="Tipo">
              <select
                className={SELECT}
                value={filters.draft.tipo}
                onChange={(event) => {
                  filters.set('tipo', event.target.value);
                }}
              >
                <option value="">Todos</option>
                <option value="RAW_MATERIAL">Materias primas</option>
                <option value="BULK">Granel</option>
                <option value="FINISHED_GOOD">Terminados</option>
                <option value="RESALE">Reventa</option>
              </select>
            </FilterField>
            <FilterField label="Bodega">
              <select
                className={SELECT}
                value={filters.draft.bodega}
                onChange={(event) => {
                  filters.set('bodega', event.target.value);
                }}
              >
                <option value="">Todas</option>
                {codes.map((warehouse) => (
                  <option key={warehouse.code} value={warehouse.code}>
                    {warehouse.name}
                  </option>
                ))}
              </select>
            </FilterField>
            <FilterField label="Código o descripción" className="w-full sm:w-60">
              <input
                className={INPUT}
                value={filters.draft.q}
                onChange={(event) => {
                  filters.set('q', event.target.value);
                }}
              />
            </FilterField>
            <label className="flex h-8 items-center gap-2 self-end text-[13px] text-ink-2">
              <input
                type="checkbox"
                className="size-4 accent-[var(--color-brand)]"
                checked={filters.draft.alertas === '1'}
                onChange={(event) => {
                  filters.set('alertas', event.target.checked ? '1' : '');
                }}
              />
              Solo con alertas
            </label>
          </FilterBar>
        }
      >
        <QueryView query={status}>
          {() => (
            <QueryGrid<StockStatus>
              title="Existencias"
              columns={columns}
              rows={rows}
              rowKey={(row) => row.productId}
              {...(has('kardex')
                ? {
                    onOpen: (row: StockStatus) => {
                      void navigate(`/inventario/kardex?producto=${row.productId}`);
                    },
                  }
                : {})}
              rowClassName={(row) => (row.oversold ? 'bg-critical-soft/30' : undefined)}
              empty="No hay productos con estos filtros."
              pageSize={100}
            />
          )}
        </QueryView>
      </QueryPanel>

      {loading ? (
        <InitialLoadDialog
          onClose={() => {
            setLoading(false);
          }}
        />
      ) : null}
    </>
  );
}

const normaliseHeader = (value: string) =>
  value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

const csvCell = (value: string) =>
  /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/** A row of the workbook that will load (it has a quantity), as the user wrote it. */
interface LoadRow {
  /** Row number in Excel. */
  line: number;
  code: string;
  warehouse: string;
  quantity: string;
}

interface LoadFile {
  name: string;
  /** The ";" CSV the API takes. */
  csv: string;
  rows: LoadRow[];
  /** Header problems (missing columns), shown instead of the preview. */
  missing: string[];
}

/**
 * The first sheet of an Excel workbook as the ";" CSV the API takes, plus the rows for the preview. Rows
 * keep their sheet number (blank lines fill the gaps) so errors name the Excel row; rows without a
 * quantity are left out, so the template can list every product and only the counted ones load.
 */
async function readLoadFile(file: File): Promise<LoadFile> {
  const sheet = await readFirstSheet(file);
  const numbers = [...sheet.keys()].sort((a, b) => a - b);
  const headerRow = numbers[0] ?? 1;
  const header = sheet.get(headerRow) ?? [];
  const columns = header.map(normaliseHeader);
  const at = (name: string) => columns.indexOf(name);
  const missing = ['codigo', 'cantidad'].filter((name) => at(name) < 0);
  const lines = [header.map(csvCell).join(';')];
  const rows: LoadRow[] = [];
  for (let number = headerRow + 1; number <= (numbers.at(-1) ?? headerRow); number++) {
    const cells = sheet.get(number);
    const quantity = cells?.[at('cantidad')] ?? '';
    if (!cells || quantity === '') {
      lines.push('');
      continue;
    }
    lines.push(header.map((_, i) => csvCell(cells[i] ?? '')).join(';'));
    rows.push({
      line: number,
      code: (cells[at('codigo')] ?? '').toUpperCase(),
      warehouse: (at('bodega') < 0 ? '' : (cells[at('bodega')] ?? '')).toUpperCase(),
      quantity,
    });
  }
  return { name: file.name, csv: lines.join('\r\n'), rows, missing };
}

const QUANTITY = /^\d+([.,]\d{1,7})?$/;

/** Template: one row per active product (codes as text, so "00224" keeps its zeros) to fill in Excel. */
function downloadTemplate(products: readonly Product[], warehouse: string) {
  downloadExcel(
    'plantilla-carga-inicial',
    'Carga inicial',
    ['codigo', 'nombre', 'tipo', 'unidad', 'bodega', 'cantidad'],
    [...products]
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((product) => [
        product.code,
        product.name,
        product.typeLabel,
        unitLabel(product.stockUnit),
        warehouse,
        '',
      ]),
  );
}

/**
 * Short task in three steps: pick the Excel workbook (.xlsx), review what it will load (rows the system
 * can already tell are wrong are marked and block the load), then confirm. Every balance is set to its
 * quantity. The workbook is read in the browser and sent as the same CSV the API already takes.
 */
function InitialLoadDialog({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<LoadFile | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const products = useProducts({ active: true });
  const warehouses = useWarehouses();
  const firstWarehouse = warehouses.data?.[0]?.code ?? '';
  const preview = useMemo(() => {
    const byCode = new Map((products.data ?? []).map((product) => [product.code, product]));
    const warehouseCodes = new Set((warehouses.data ?? []).map((warehouse) => warehouse.code));
    return (file?.rows ?? []).map((row) => {
      const product = byCode.get(row.code);
      const warehouse = row.warehouse || firstWarehouse;
      const problem = !product
        ? 'Código no encontrado'
        : !warehouseCodes.has(warehouse)
          ? `No existe la bodega ${warehouse}`
          : !QUANTITY.test(row.quantity)
            ? 'Cantidad inválida'
            : null;
      return { ...row, product, warehouse, problem };
    });
  }, [file, products.data, warehouses.data, firstWarehouse]);
  const problems = preview.filter((row) => row.problem).length;
  const byWarehouse = [...new Set(preview.map((row) => row.warehouse))].map((code) => ({
    code,
    count: preview.filter((row) => row.warehouse === code).length,
  }));
  const ready = file !== null && file.missing.length === 0 && preview.length > 0 && problems === 0;
  const load = useAction(
    (csv: string) =>
      api.post<{ rows: number; movements: number }>('/v1/inventory/initial-load', csv),
    {
      success: (result) =>
        `Carga inicial lista: ${String(result.rows)} filas, ${String(result.movements)} saldos actualizados`,
    },
  );
  const lineErrors = load.error instanceof ApiError ? (load.error.problem.errors ?? []) : [];
  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    if (!picked) return;
    load.reset();
    setReadError(null);
    setFile(null);
    if (!/\.xlsx$/i.test(picked.name)) {
      setReadError('El archivo debe ser un libro de Excel (.xlsx). Usa la plantilla.');
      return;
    }
    try {
      setFile(await readLoadFile(picked));
    } catch {
      setReadError('No se pudo leer el archivo. Guárdalo como libro de Excel (.xlsx).');
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title="Carga inicial de inventario"
      description="Libro de Excel (.xlsx) con columnas codigo, cantidad y bodega (código; si va vacía, la primera bodega). Cada saldo queda en la cantidad indicada; las filas sin cantidad se omiten."
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Volver
          </Button>
          <Button
            size="sm"
            icon={<FileUp className="size-4" />}
            disabled={!ready}
            onClick={() => {
              setConfirming(true);
            }}
          >
            Cargar archivo
          </Button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface-2 px-3 py-2.5">
        <span className="text-[13px] text-ink-2">
          Baja la plantilla con los productos activos, llena la cantidad y súbela.
        </span>
        <Button
          variant="secondary"
          size="sm"
          icon={<FileSpreadsheet className="size-4" />}
          disabled={!products.data}
          onClick={() => {
            downloadTemplate(products.data ?? [], warehouses.data?.[0]?.code ?? '');
          }}
        >
          Plantilla Excel
        </Button>
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-[12px] font-medium text-ink-3">Archivo de Excel (.xlsx)</span>
        <input
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="text-[13.5px] file:mr-3 file:h-8 file:rounded-[5px] file:border file:border-line-strong file:bg-surface file:px-3 file:text-[13px]"
          onChange={(event) => {
            void pick(event);
          }}
        />
        <span className="text-[12px] text-ink-3">
          {file ? file.name : 'Sube la plantilla con la columna cantidad llena.'}
        </span>
      </label>
      {readError ? (
        <p className="mt-4 rounded-md bg-critical-soft px-4 py-3 text-sm">{readError}</p>
      ) : null}
      {file && file.missing.length > 0 ? (
        <p className="mt-4 rounded-md bg-critical-soft px-4 py-3 text-sm">
          A la primera fila le faltan columnas: {file.missing.join(', ')}. Usa la plantilla.
        </p>
      ) : null}
      {file?.missing.length === 0 ? (
        <div className="mt-4">
          <p className="mb-2 text-[13px] text-ink-2">
            {preview.length === 0
              ? 'El archivo no tiene filas con cantidad: no hay nada para cargar.'
              : `Revisa lo que se va a cargar: ${preview.length === 1 ? '1 saldo' : `${String(preview.length)} saldos`}.`}
            {problems > 0 ? (
              <span className="font-medium text-critical">
                {' '}
                {problems === 1 ? '1 fila tiene' : `${String(problems)} filas tienen`} problemas:
                corrígelas en Excel y vuelve a subir el archivo.
              </span>
            ) : null}
          </p>
          {preview.length > 0 ? (
            <div className="max-h-80 overflow-auto rounded-md border border-line">
              <table className="w-full text-[13px]">
                <thead className="sticky top-0 bg-surface-2 text-left text-[12px] text-ink-3">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Fila</th>
                    <th className="px-3 py-1.5 font-medium">Código</th>
                    <th className="px-3 py-1.5 font-medium">Producto</th>
                    <th className="px-3 py-1.5 font-medium">Bodega</th>
                    <th className="px-3 py-1.5 text-right font-medium">Cantidad</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.map((row) => (
                    <tr
                      key={row.line}
                      className={cn(
                        'border-t border-line',
                        row.problem ? 'bg-critical-soft' : undefined,
                      )}
                    >
                      <td className="px-3 py-1.5 text-ink-3 tabular-nums">{row.line}</td>
                      <td className="px-3 py-1.5 tabular-nums">{row.code || '—'}</td>
                      <td className="px-3 py-1.5">
                        {row.product?.name ?? (
                          <span className="font-medium text-critical">{row.problem}</span>
                        )}
                        {row.product && row.problem ? (
                          <span className="block text-[12px] font-medium text-critical">
                            {row.problem}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-1.5">{row.warehouse}</td>
                      <td className="px-3 py-1.5 text-right font-semibold tabular-nums">
                        {QUANTITY.test(row.quantity)
                          ? formatDecimal(row.quantity.replace(',', '.'))
                          : row.quantity}{' '}
                        {row.product ? unitLabel(row.product.stockUnit) : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={confirming}
        title="¿Cargar las existencias del archivo?"
        description={`${preview.length === 1 ? 'El saldo de 1 producto queda' : `Los saldos de ${String(preview.length)} productos quedan`} en las cantidades del archivo (${byWarehouse.map((group) => `${group.code}: ${String(group.count)}`).join(', ')}). Lo que había en esos productos y bodegas se reemplaza, y queda en el kárdex con tu nombre.`}
        confirmLabel="Cargar existencias"
        loading={load.isPending}
        onClose={() => {
          setConfirming(false);
        }}
        onConfirm={() => {
          if (!file) return;
          load.mutate(file.csv, {
            onSuccess: onClose,
            onSettled: () => {
              setConfirming(false);
            },
          });
        }}
      />
      {lineErrors.length > 0 ? (
        <div className="mt-4 rounded-md bg-critical-soft px-4 py-3 text-sm">
          <p className="font-medium">No se cargó nada. Corrige estas filas:</p>
          <ul className="mt-1.5 list-disc pl-5">
            {lineErrors.map((error) => (
              <li key={`${String(error.line)}-${error.message}`}>
                Fila {error.line}: {error.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Dialog>
  );
}
