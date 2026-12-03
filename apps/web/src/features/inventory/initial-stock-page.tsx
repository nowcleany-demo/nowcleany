import { useQueryClient } from '@tanstack/react-query';
import {
  CircleAlert,
  CircleCheck,
  FileSpreadsheet,
  FileUp,
  FolderOpen,
  Warehouse,
} from 'lucide-react';
import { type ChangeEvent, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../../api/client';
import { useProducts, useStockStatus, useWarehouses } from '../../api/hooks';
import type { Product } from '../../api/types';
import { useProfile } from '../../auth/session';
import {
  DocumentScreen,
  DocumentSection,
  DocumentToolbar,
  downloadExcel,
  HeaderField,
  HeaderGrid,
  type QueryColumn,
  QueryGrid,
  useWorkTab,
} from '../../components/erp';
import { readFirstSheet } from '../../components/erp/xlsx-read';
import { Qty } from '../../components/qty';
import { Chip } from '../../components/status';
import { useToast } from '../../components/toast';
import { cn } from '../../components/ui';
import { formatDate, todayIso, unitLabel } from '../../lib/format';
import { ConfirmDialog, DocumentNotice } from './erp-kit';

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
  /** Rows with a code but no quantity (left out on purpose). */
  skipped: number;
  /** Required columns missing from the first row. */
  missing: string[];
}

interface PreviewRow extends LoadRow {
  product: Product | undefined;
  warehouseName: string;
  problem: string | null;
}

const QUANTITY = /^\d+([.,]\d{1,7})?$/;

const normaliseHeader = (value: string) =>
  value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

const csvCell = (value: string) =>
  /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/**
 * The first sheet of an Excel workbook as the ";" CSV the API takes, plus the rows to review. Rows keep
 * their sheet number (blank lines fill the gaps) so errors name the Excel row; rows without a quantity
 * are left out, so the template can list every product and only the counted ones load.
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
  let skipped = 0;
  for (let number = headerRow + 1; number <= (numbers.at(-1) ?? headerRow); number++) {
    const cells = sheet.get(number);
    const quantity = cells?.[at('cantidad')] ?? '';
    if (!cells || quantity === '') {
      if (cells) skipped++;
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
  return { name: file.name, csv: lines.join('\r\n'), rows, skipped, missing };
}

/** Template: one row per active product (codes as text, so "00224" keeps its zeros) to fill in Excel. */
function downloadTemplate(products: readonly Product[], warehouse: string) {
  downloadExcel(
    'plantilla-saldo-inicial',
    'Saldo inicial',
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
 * Initial stock (saldo inicial) from an Excel workbook, as a document screen: pick the file, review
 * every row next to the current balance (rows the system can already tell are wrong are listed and
 * block the load), then confirm. Each balance is set to the file's quantity with an INITIAL_LOAD
 * movement in the kardex.
 */
export function InitialStockPage() {
  useWorkTab('Saldo inicial');
  const profile = useProfile();
  const toast = useToast();
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<LoadFile | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<{ line: number; message: string }[]>([]);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState<{ name: string; balances: number } | null>(null);
  const products = useProducts({ active: true });
  const warehouses = useWarehouses();
  const stock = useStockStatus();
  const firstWarehouse = warehouses.data?.[0];

  const preview = useMemo<PreviewRow[]>(() => {
    const byCode = new Map((products.data ?? []).map((product) => [product.code, product]));
    const byWarehouse = new Map((warehouses.data ?? []).map((item) => [item.code, item]));
    const serverByLine = new Map(serverErrors.map((error) => [error.line, error.message]));
    return (file?.rows ?? []).map((row) => {
      const product = byCode.get(row.code);
      const code = row.warehouse || (firstWarehouse?.code ?? '');
      const warehouse = byWarehouse.get(code);
      const problem = !row.code
        ? 'Falta el código'
        : !product
          ? `No existe el producto ${row.code} (o está inactivo)`
          : !warehouse
            ? `No existe la bodega ${code}`
            : !QUANTITY.test(row.quantity)
              ? `Cantidad inválida: «${row.quantity}» (solo números, hasta 7 decimales)`
              : (serverByLine.get(row.line) ?? null);
      return { ...row, warehouse: code, warehouseName: warehouse?.name ?? code, product, problem };
    });
  }, [file, products.data, warehouses.data, firstWarehouse, serverErrors]);

  const current = useMemo(() => {
    const map = new Map<string, { quantity: string; unit: string }>();
    for (const row of stock.data ?? []) {
      for (const item of row.byWarehouse) map.set(`${row.code}|${item.warehouseCode}`, item.onHand);
    }
    return map;
  }, [stock.data]);

  const errors = preview.filter((row) => row.problem);
  const ok = preview.length - errors.length;
  const byWarehouse = [...new Set(preview.map((row) => row.warehouseName))].map((name) => ({
    name,
    count: preview.filter((row) => row.warehouseName === name).length,
  }));
  const ready =
    file !== null && file.missing.length === 0 && preview.length > 0 && errors.length === 0;

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (!picked) return;
    setReadError(null);
    setServerErrors([]);
    setLoaded(null);
    setOnlyErrors(false);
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

  const save = async () => {
    if (!file) return;
    setSaving(true);
    try {
      const result = await api.post<{ rows: number; movements: number }>(
        '/v1/inventory/initial-load',
        file.csv,
      );
      await queryClient.invalidateQueries({ queryKey: ['inventory'] });
      setLoaded({ name: file.name, balances: result.movements });
      setFile(null);
      toast.show({
        tone: 'success',
        message: `Saldo inicial cargado: ${String(result.movements)} saldos actualizados`,
      });
    } catch (error) {
      const lines = error instanceof ApiError ? (error.problem.errors ?? []) : [];
      if (lines.length > 0) {
        setServerErrors(lines.map((line) => ({ line: line.line ?? 0, message: line.message })));
        setOnlyErrors(true);
      } else {
        setReadError(
          error instanceof ApiError ? error.message : 'No se pudo cargar el saldo inicial.',
        );
      }
    } finally {
      setSaving(false);
      setConfirming(false);
    }
  };

  const columns: QueryColumn<PreviewRow>[] = [
    {
      key: 'line',
      header: 'Fila',
      align: 'right',
      sort: (row) => row.line,
      csv: (row) => row.line,
      render: (row) => <span className="text-ink-3 tabular-nums">{row.line}</span>,
      className: 'w-16',
    },
    {
      key: 'status',
      header: 'Estado',
      sort: (row) => (row.problem ? 0 : 1),
      csv: (row) => row.problem ?? 'Correcta',
      render: (row) =>
        row.problem ? (
          <span className="flex items-start gap-1.5 font-medium text-critical">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            {row.problem}
          </span>
        ) : (
          <span className="flex items-center gap-1.5 text-good">
            <CircleCheck aria-hidden className="size-4" />
            Correcta
          </span>
        ),
    },
    {
      key: 'code',
      header: 'Código',
      sort: (row) => row.code,
      csv: (row) => row.code,
      render: (row) => <span className="tabular-nums">{row.code || '—'}</span>,
    },
    {
      key: 'name',
      header: 'Producto',
      sort: (row) => row.product?.name ?? '',
      csv: (row) => row.product?.name ?? '',
      render: (row) => row.product?.name ?? <span className="text-ink-3">—</span>,
    },
    {
      key: 'warehouse',
      header: 'Bodega',
      sort: (row) => row.warehouseName,
      csv: (row) => row.warehouseName,
      render: (row) => row.warehouseName,
    },
    {
      key: 'current',
      header: 'Saldo actual',
      align: 'right',
      csv: (row) => current.get(`${row.code}|${row.warehouse}`)?.quantity ?? '',
      render: (row) => {
        const value = current.get(`${row.code}|${row.warehouse}`);
        return row.product ? (
          <Qty value={value ?? { quantity: '0', unit: row.product.stockUnit }} dimZero />
        ) : (
          <span className="text-ink-3">—</span>
        );
      },
    },
    {
      key: 'quantity',
      header: 'Saldo inicial',
      align: 'right',
      csv: (row) => row.quantity,
      render: (row) =>
        row.product && QUANTITY.test(row.quantity) ? (
          <Qty
            value={{ quantity: row.quantity.replace(',', '.'), unit: row.product.stockUnit }}
            emphasis
          />
        ) : (
          <span className="font-semibold text-critical tabular-nums">{row.quantity}</span>
        ),
    },
  ];

  return (
    <>
      <DocumentScreen
        kind="Saldo inicial de inventario"
        number={file ? file.name : 'Nuevo'}
        status={
          file?.missing.length === 0 && preview.length > 0 ? (
            errors.length > 0 ? (
              <Chip tone="critical" icon={CircleAlert}>
                {errors.length === 1
                  ? '1 fila con error'
                  : `${String(errors.length)} filas con error`}
              </Chip>
            ) : (
              <Chip tone="good" icon={CircleCheck}>
                Listo para cargar
              </Chip>
            )
          ) : null
        }
        toolbar={
          <DocumentToolbar
            actions={[
              {
                label: 'Cargar saldos',
                icon: FileUp,
                shortcut: 'Ctrl+S',
                primary: true,
                loading: saving,
                disabled: !ready,
                onClick: () => {
                  if (ready && !saving) setConfirming(true);
                },
              },
              {
                label: file ? 'Elegir otro archivo' : 'Elegir archivo',
                icon: FolderOpen,
                onClick: () => input.current?.click(),
              },
              {
                label: 'Plantilla Excel',
                icon: FileSpreadsheet,
                disabled: !products.data,
                onClick: () => {
                  downloadTemplate(products.data ?? [], firstWarehouse?.code ?? '');
                },
              },
              { label: 'Existencias', icon: Warehouse, to: '/inventario' },
            ]}
            closeTo="/inventario"
          />
        }
        notes={
          <span className="text-[12.5px] text-ink-3">
            Cada saldo queda en la cantidad del archivo (reemplaza lo que había en ese producto y
            bodega) y se registra en el kárdex como movimiento de <strong>saldo inicial</strong> con
            tu nombre. Si una fila tiene error no se carga nada.
          </span>
        }
        totals={
          file?.missing.length === 0
            ? [
                { label: 'Filas a cargar', value: preview.length },
                { label: 'Omitidas sin cantidad', value: file.skipped },
                { label: 'Con error', value: errors.length },
                { label: 'Correctas', value: ok, strong: true },
              ]
            : []
        }
        signatures={[{ label: 'Elaboró', name: profile.fullName, at: formatDate(todayIso()) }]}
      >
        <input
          ref={input}
          type="file"
          hidden
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(event) => {
            void pick(event);
          }}
        />
        {loaded ? (
          <DocumentNotice tone="info">
            Se cargó el saldo inicial de {loaded.name}:{' '}
            {loaded.balances === 1
              ? '1 saldo actualizado'
              : `${String(loaded.balances)} saldos actualizados`}
            .{' '}
            <Link
              to={`/inventario/kardex?tipo=INITIAL_LOAD&desde=${todayIso()}`}
              className="font-medium text-brand underline underline-offset-2"
            >
              Ver en el kárdex
            </Link>
          </DocumentNotice>
        ) : null}
        {readError ? <DocumentNotice tone="critical">{readError}</DocumentNotice> : null}
        {file && file.missing.length > 0 ? (
          <DocumentNotice tone="critical">
            A la primera fila del archivo le faltan columnas: {file.missing.join(', ')}. Usa la
            plantilla.
          </DocumentNotice>
        ) : null}
        <HeaderGrid>
          <HeaderField label="Archivo" span={2}>
            <span className="text-[14px]">
              {file?.name ?? 'Ninguno: elige el archivo de Excel'}
            </span>
          </HeaderField>
          <HeaderField label="Fecha">
            <span className="text-[14px]">{formatDate(todayIso())}</span>
          </HeaderField>
          <HeaderField label="Bodega si la fila no trae">
            <span className="text-[14px]">{firstWarehouse?.name ?? '—'}</span>
          </HeaderField>
        </HeaderGrid>

        {!file ? (
          <DocumentSection title="Cómo cargar el saldo inicial">
            <ol className="list-decimal space-y-1.5 pl-5 text-[13.5px] text-ink-2">
              <li>
                Pulsa <strong>Plantilla Excel</strong>: trae todos los productos activos con su
                código, unidad y bodega.
              </li>
              <li>
                Llena la columna <strong>cantidad</strong> de lo que hay. Las filas sin cantidad no
                se cargan; si un producto está en dos bodegas, copia la fila y cambia la bodega.
              </li>
              <li>
                Pulsa <strong>Elegir archivo</strong>, revisa la tabla y corrige en Excel las filas
                con error.
              </li>
              <li>
                Pulsa <strong>Cargar saldos</strong> y confirma.
              </li>
            </ol>
          </DocumentSection>
        ) : null}

        {errors.length > 0 ? (
          <DocumentSection
            title={
              serverErrors.length > 0
                ? 'El sistema rechazó estas filas: corrígelas en Excel y vuelve a elegir el archivo'
                : 'Errores: corrígelos en Excel y vuelve a elegir el archivo'
            }
          >
            <ul className="divide-y divide-line rounded-md border border-critical/30 bg-critical-soft/40 text-[13.5px]">
              {errors.map((row) => (
                <li key={row.line} className="flex flex-wrap gap-x-3 px-3 py-1.5">
                  <span className="w-16 shrink-0 font-medium tabular-nums">Fila {row.line}</span>
                  <span className="w-24 shrink-0 tabular-nums text-ink-2">{row.code || '—'}</span>
                  <span className="text-critical">{row.problem}</span>
                </li>
              ))}
            </ul>
          </DocumentSection>
        ) : null}

        {file?.missing.length === 0 ? (
          <DocumentSection title="Lo que se va a cargar" flush>
            {preview.length === 0 ? (
              <p className="px-5 py-4 text-[13.5px] text-ink-2">
                El archivo no tiene filas con cantidad: no hay nada para cargar.
              </p>
            ) : (
              <QueryGrid
                title="Saldo inicial"
                exportName="revision-saldo-inicial"
                columns={columns}
                rows={onlyErrors ? errors : preview}
                rowKey={(row) => String(row.line)}
                rowClassName={(row) => (row.problem ? 'bg-critical-soft/50' : undefined)}
                initialSort={{ key: 'line', direction: 'asc' }}
                actions={
                  errors.length > 0 ? (
                    <div className="flex gap-1">
                      {[
                        { value: false, label: `Todas (${String(preview.length)})` },
                        { value: true, label: `Solo errores (${String(errors.length)})` },
                      ].map((option) => (
                        <button
                          key={option.label}
                          type="button"
                          onClick={() => {
                            setOnlyErrors(option.value);
                          }}
                          className={cn(
                            'h-8 rounded-[5px] px-2.5 text-[13px]',
                            onlyErrors === option.value
                              ? 'bg-brand text-white'
                              : 'text-ink-2 hover:bg-surface-2',
                          )}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  ) : null
                }
              />
            )}
          </DocumentSection>
        ) : null}
      </DocumentScreen>
      <ConfirmDialog
        open={confirming}
        title="¿Cargar el saldo inicial?"
        description={`${preview.length === 1 ? 'El saldo de 1 producto queda' : `Los saldos de ${String(preview.length)} productos quedan`} en las cantidades del archivo (${byWarehouse.map((group) => `${group.name}: ${String(group.count)}`).join('; ')}). Lo que había en esos productos y bodegas se reemplaza y queda en el kárdex como saldo inicial con tu nombre.`}
        confirmLabel="Cargar saldos"
        loading={saving}
        onClose={() => {
          setConfirming(false);
        }}
        onConfirm={() => {
          void save();
        }}
      />
    </>
  );
}
