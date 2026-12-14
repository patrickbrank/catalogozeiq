import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { Order, OrderStatus, QuoteItem } from '@/types';
import { formatPhoneBR } from '@/lib/constants/avatars';

export interface OrderPdfOptions {
  includePrices?: boolean;
  siteName?: string;
  logoDataUrl?: string | null;
}

export interface GeneratedOrderPdf {
  fileName: string;
  blob: Blob;
  title: string;
}

const ZEIQ_BLACK: [number, number, number] = [10, 10, 10];
const ZEIQ_ORANGE: [number, number, number] = [255, 85, 0];
const SLATE_900: [number, number, number] = [15, 23, 42];
const SLATE_700: [number, number, number] = [51, 65, 85];
const SLATE_500: [number, number, number] = [100, 116, 139];
const SLATE_400: [number, number, number] = [148, 163, 184];
const BG_LIGHT: [number, number, number] = [248, 250, 252];
const BORDER_LIGHT: [number, number, number] = [226, 232, 240];

const STATUS_META: Record<
  OrderStatus,
  { label: string; text: [number, number, number]; bg: [number, number, number] }
> = {
  pending: { label: 'Pendente', text: [180, 83, 9], bg: [254, 243, 199] },
  approved: { label: 'Aprovado', text: [29, 78, 216], bg: [219, 234, 254] },
  processing: { label: 'Em Separação', text: [67, 56, 202], bg: [224, 231, 255] },
  shipped: { label: 'Despachado', text: [126, 34, 206], bg: [243, 232, 255] },
  delivered: { label: 'Entregue', text: [4, 120, 87], bg: [209, 250, 229] },
  cancelled: { label: 'Cancelado', text: [190, 18, 60], bg: [255, 228, 230] },
};

let cachedLogoDataUrl: string | null | undefined;

export function sanitizePdfText(value?: string | null): string {
  if (!value) return '';
  return String(value)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u00A0/g, ' ')
    // Remove emojis e pictogramas que a fonte WinAnsi padrão não renderiza
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatCurrencyBRL(value: number): string {
  return `R$ ${value.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDateTimeBR(iso?: string | null): string {
  if (!iso) return 'Não informada';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Não informada';
  const datePart = d.toLocaleDateString('pt-BR');
  const timePart = d.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${datePart} às ${timePart}`;
}

function formatPhoneDisplay(phone?: string | null): string {
  if (!phone) return 'Não informado';
  const formatted = formatPhoneBR(phone);
  return formatted || phone;
}

function buildSafeFileSlug(orderNumber?: string | null, fallbackId?: string): string {
  const raw = (orderNumber || fallbackId || 'PEDIDO').replace(/^#/, '').trim();
  const safe = raw.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return safe || 'PEDIDO';
}

async function loadZeiqLogoDataUrl(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  if (cachedLogoDataUrl !== undefined) return cachedLogoDataUrl;

  try {
    const res = await fetch('/images/logo-zeiq.png', { cache: 'force-cache' });
    if (!res.ok) {
      cachedLogoDataUrl = null;
      return null;
    }
    const blob = await res.blob();
    const dataUrl = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        resolve(typeof reader.result === 'string' ? reader.result : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
    cachedLogoDataUrl = dataUrl;
    return dataUrl;
  } catch {
    cachedLogoDataUrl = null;
    return null;
  }
}

function formatItemBreakdownLines(item: QuoteItem): string[] {
  const lines: string[] = [];
  const cleanName = sanitizePdfText(item.productName) || 'Produto sem nome';
  lines.push(cleanName);

  const metaParts: string[] = [];
  if (item.sku) {
    metaParts.push(`SKU: ${sanitizePdfText(item.sku)}`);
  }
  if (item.isPromo) {
    metaParts.push('Campanha Promocional');
  }
  if (metaParts.length > 0) {
    lines.push(metaParts.join('  •  '));
  }

  if (item.sizeBreakdown && Object.keys(item.sizeBreakdown).length > 0) {
    const entries = Object.entries(item.sizeBreakdown).filter(([, q]) => Number(q) > 0);
    if (entries.length > 0) {
      const gradeStr = entries
        .map(([sz, q]) => {
          const vSku = item.sku_by_size?.[sz];
          return vSku ? `${q}x ${sz} [${sanitizePdfText(vSku)}]` : `${q}x ${sz}`;
        })
        .join('  |  ');
      lines.push(`Grade: ${gradeStr}`);
    }
  } else if (item.selectedSize) {
    lines.push(`Tamanho: ${sanitizePdfText(item.selectedSize)}`);
  }

  if (item.notes) {
    lines.push(`Obs.: ${sanitizePdfText(item.notes)}`);
  }

  return lines;
}

export async function generateOrderPdfDocument(
  order: Order,
  options: OrderPdfOptions = {}
): Promise<GeneratedOrderPdf> {
  const includePrices = options.includePrices !== false;
  const siteName = sanitizePdfText(options.siteName || 'Zeiq Sports — Catálogo de Revenda');
  const orderSlug = buildSafeFileSlug(order.order_number, order.id?.slice(0, 8));
  const displayOrderNumber = order.order_number?.replace(/^#/, '') || orderSlug;
  const fileName = includePrices ? `Pedido-${orderSlug}.pdf` : `Romaneio-${orderSlug}.pdf`;
  const title = `${includePrices ? 'Pedido' : 'Romaneio'} #${displayOrderNumber}`;

  const logoDataUrl =
    options.logoDataUrl !== undefined ? options.logoDataUrl : await loadZeiqLogoDataUrl();

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
  const margin = 14;
  const contentWidth = pageWidth - margin * 2; // 182mm

  // Barra superior executiva (Preto Zeiq + Laranja Zeiq)
  doc.setFillColor(...ZEIQ_BLACK);
  doc.rect(0, 0, pageWidth * 0.72, 2.6, 'F');
  doc.setFillColor(...ZEIQ_ORANGE);
  doc.rect(pageWidth * 0.72, 0, pageWidth * 0.28, 2.6, 'F');

  // Logo + Subtítulo institucional (Esquerda)
  if (logoDataUrl) {
    try {
      // logo-zeiq.png tem proporção 1024x288 (3.555:1)
      doc.addImage(logoDataUrl, 'PNG', margin, 10, 34, 9.56);
    } catch {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(17);
      doc.setTextColor(...ZEIQ_BLACK);
      doc.text('ZEIQ SPORTS', margin, 17);
    }
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(17);
    doc.setTextColor(...ZEIQ_BLACK);
    doc.text('ZEIQ SPORTS', margin, 17);
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...ZEIQ_ORANGE);
  doc.text(
    includePrices ? 'ESPELHO DE PEDIDO B2B' : 'ROMANEIO DE SEPARAÇÃO • ESTOQUE',
    margin,
    24.2
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(...SLATE_500);
  doc.text(siteName, margin, 28.5);

  // Número do Pedido, Data e Status (Direita)
  const badgeText = `#${displayOrderNumber}`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  const badgeWidth = Math.max(34, doc.getTextWidth(badgeText) + 10);
  const badgeX = pageWidth - margin - badgeWidth;
  doc.setFillColor(...SLATE_900);
  doc.roundedRect(badgeX, 9.5, badgeWidth, 8.2, 2, 2, 'F');
  doc.setTextColor(255, 255, 255);
  doc.text(badgeText, badgeX + badgeWidth / 2, 15, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(...SLATE_500);
  doc.text(`Emitido em ${formatDateTimeBR(order.created_at)}`, pageWidth - margin, 22.2, {
    align: 'right',
  });

  const statusMeta = STATUS_META[order.status] || STATUS_META.pending;
  const statusLabel = `Status: ${statusMeta.label}`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  const statusWidth = doc.getTextWidth(statusLabel) + 7;
  const statusX = pageWidth - margin - statusWidth;
  doc.setFillColor(...statusMeta.bg);
  doc.roundedRect(statusX, 24.4, statusWidth, 5.8, 1.5, 1.5, 'F');
  doc.setTextColor(...statusMeta.text);
  doc.text(statusLabel, statusX + statusWidth / 2, 28.4, { align: 'center' });

  // Linha divisória do cabeçalho
  doc.setDrawColor(...BORDER_LIGHT);
  doc.setLineWidth(0.35);
  doc.line(margin, 33.5, pageWidth - margin, 33.5);

  // ==========================================================
  // BLOCO DE INFORMAÇÕES (2 COLUNAS DINÂMICAS)
  // ==========================================================
  const cardGap = 4;
  const cardWidth = (contentWidth - cardGap) / 2; // 89mm
  const cardTextWidth = cardWidth - 8; // 81mm
  const cardsTopY = 37;

  const profile = order.customer_profile;
  const companyName = sanitizePdfText(
    order.buyer_company || profile?.store_name || order.buyer_name
  );
  const buyerName = sanitizePdfText(order.buyer_name || profile?.contact_name || 'Não informado');
  const cnpjCpf = sanitizePdfText(profile?.cnpj_cpf) || 'Não informado';
  const buyerPhone = sanitizePdfText(formatPhoneDisplay(order.buyer_phone || profile?.phone));
  const buyerEmail = sanitizePdfText(order.buyer_email) || 'Não informado';

  const addressParts = [
    sanitizePdfText(profile?.address),
    sanitizePdfText(profile?.city),
    sanitizePdfText(profile?.state),
    profile?.cep ? `CEP ${sanitizePdfText(profile.cep)}` : '',
  ].filter(Boolean);
  const addressStr = addressParts.length > 0 ? addressParts.join(' - ') : 'Endereço a confirmar';

  const items = Array.isArray(order.items) ? order.items : [];
  const totalPieces =
    order.total_pieces || items.reduce((acc, it) => acc + (Number(it.quantity) || 0), 0);

  const resellerName =
    sanitizePdfText(order.reseller_name || order.representative_name) ||
    'Atendimento Direto Zeiq';
  const resellerWa = order.reseller_whatsapp
    ? sanitizePdfText(formatPhoneDisplay(order.reseller_whatsapp))
    : '';
  const resellerEmail = sanitizePdfText(order.reseller_email);
  const trackingCode = sanitizePdfText(order.tracking_code);

  const leftRows: Array<{ label: string; value: string; bold?: boolean }> = [
    { label: 'Loja / Empresa:', value: companyName || 'Não informado', bold: true },
    { label: 'Responsável:', value: buyerName },
    { label: 'CNPJ / CPF:', value: cnpjCpf },
    { label: 'WhatsApp / Tel:', value: buyerPhone },
    { label: 'E-mail:', value: buyerEmail },
    { label: 'Endereço:', value: addressStr },
  ];

  const rightRows: Array<{ label: string; value: string; bold?: boolean }> = [
    { label: 'Representante:', value: resellerName, bold: true },
    ...(resellerWa ? [{ label: 'WhatsApp Rep.:', value: resellerWa }] : []),
    ...(resellerEmail ? [{ label: 'E-mail Rep.:', value: resellerEmail }] : []),
    {
      label: 'Volume:',
      value: `${totalPieces} un. (${items.length} ${items.length === 1 ? 'modelo' : 'modelos'})`,
    },
    { label: 'Status Atual:', value: statusMeta.label },
    ...(trackingCode ? [{ label: 'Rastreamento:', value: trackingCode, bold: true }] : []),
  ];

  const measureCardHeight = (rows: Array<{ label: string; value: string }>) => {
    let h = 10; // título + padding superior
    doc.setFontSize(8);
    for (const row of rows) {
      const fullLine = `${row.label} ${row.value}`;
      const wrapped = doc.splitTextToSize(fullLine, cardTextWidth);
      h += wrapped.length * 3.8 + 0.8;
    }
    return h + 3;
  };

  const cardHeight = Math.max(measureCardHeight(leftRows), measureCardHeight(rightRows));

  const drawInfoCard = (
    x: number,
    titleText: string,
    rows: Array<{ label: string; value: string; bold?: boolean }>
  ) => {
    doc.setFillColor(...BG_LIGHT);
    doc.setDrawColor(...BORDER_LIGHT);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, cardsTopY, cardWidth, cardHeight, 2.2, 2.2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(...ZEIQ_ORANGE);
    doc.text(titleText, x + 4, cardsTopY + 5.2);

    let cursorY = cardsTopY + 9.8;
    for (const row of rows) {
      doc.setFont('helvetica', row.bold ? 'bold' : 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...(row.bold ? SLATE_900 : SLATE_700));
      const fullLine = `${row.label} ${row.value}`;
      const wrapped = doc.splitTextToSize(fullLine, cardTextWidth);
      doc.text(wrapped, x + 4, cursorY);
      cursorY += wrapped.length * 3.8 + 0.8;
    }
  };

  drawInfoCard(margin, 'DADOS DO LOJISTA / COMPRADOR', leftRows);
  drawInfoCard(margin + cardWidth + cardGap, 'ATENDIMENTO & LOGÍSTICA', rightRows);

  // ==========================================================
  // TABELA DE ITENS DO PEDIDO
  // ==========================================================
  const tableStartY = cardsTopY + cardHeight + 5.5;

  const hasAnyPrice = items.some((it) => it.price != null && Number(it.price) > 0);
  let totalOrderValue = 0;

  const tableHead = includePrices
    ? [['#', 'Produto / SKU / Grade de Tamanhos', 'Qtd', 'Unit.', 'Subtotal']]
    : [['#', 'Produto / SKU / Grade de Tamanhos', 'Qtd', 'Conf.']];

  const tableBody =
    items.length > 0
      ? items.map((item, idx) => {
          const qty = Number(item.quantity) || 1;
          const unitPrice = item.price != null && Number(item.price) > 0 ? Number(item.price) : 0;
          const subtotal = unitPrice * qty;
          totalOrderValue += subtotal;

          const descText = formatItemBreakdownLines(item).join('\n');

          if (includePrices) {
            return [
              String(idx + 1).padStart(2, '0'),
              descText,
              `${qty} un.`,
              unitPrice > 0 ? formatCurrencyBRL(unitPrice) : 'Consultar',
              unitPrice > 0 ? formatCurrencyBRL(subtotal) : 'Consultar',
            ];
          }

          return [String(idx + 1).padStart(2, '0'), descText, `${qty} un.`, '[   ]'];
        })
      : [
          includePrices
            ? ['—', 'Nenhum item encontrado neste pedido.', '0', '—', '—']
            : ['—', 'Nenhum item encontrado neste pedido.', '0', '—'],
        ];

  const columnStyles: Record<number, any> = includePrices
    ? {
        0: { cellWidth: 10, halign: 'center', fontStyle: 'bold', textColor: SLATE_500 },
        1: { cellWidth: 108, halign: 'left' },
        2: { cellWidth: 16, halign: 'center', fontStyle: 'bold', textColor: SLATE_900 },
        3: { cellWidth: 23, halign: 'right' },
        4: { cellWidth: 25, halign: 'right', fontStyle: 'bold', textColor: SLATE_900 },
      }
    : {
        0: { cellWidth: 12, halign: 'center', fontStyle: 'bold', textColor: SLATE_500 },
        1: { cellWidth: 134, halign: 'left' },
        2: { cellWidth: 20, halign: 'center', fontStyle: 'bold', textColor: SLATE_900 },
        3: { cellWidth: 16, halign: 'center', fontStyle: 'bold', textColor: SLATE_500 },
      };

  autoTable(doc, {
    startY: tableStartY,
    margin: { left: margin, right: margin, top: 14, bottom: 20 },
    head: tableHead,
    body: tableBody,
    theme: 'grid',
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    styles: {
      font: 'helvetica',
      fontSize: 8.1,
      textColor: SLATE_700,
      lineColor: BORDER_LIGHT,
      lineWidth: 0.25,
      cellPadding: { top: 2.5, right: 2.5, bottom: 2.5, left: 2.5 },
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: SLATE_900,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8.2,
      cellPadding: { top: 2.8, right: 2.5, bottom: 2.8, left: 2.5 },
    },
    alternateRowStyles: {
      fillColor: [250, 251, 253],
    },
    columnStyles,
  });

  // ==========================================================
  // RESUMO FINANCEIRO & OBSERVAÇÕES
  // ==========================================================
  let cursorY = ((doc as any).lastAutoTable?.finalY || tableStartY) + 6;
  const summaryBoxHeight = includePrices ? 21 : 15;

  if (cursorY + summaryBoxHeight > pageHeight - 22) {
    doc.addPage();
    cursorY = 18;
  }

  const summaryWidth = 84;
  const summaryX = pageWidth - margin - summaryWidth;
  doc.setFillColor(...BG_LIGHT);
  doc.setDrawColor(...BORDER_LIGHT);
  doc.setLineWidth(0.35);
  doc.roundedRect(summaryX, cursorY, summaryWidth, summaryBoxHeight, 2.2, 2.2, 'FD');

  // Filete laranja lateral no card de resumo
  doc.setFillColor(...ZEIQ_ORANGE);
  doc.rect(summaryX, cursorY + 1.5, 1.4, summaryBoxHeight - 3, 'F');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...SLATE_700);
  doc.text(`Modelos no pedido: ${items.length}`, summaryX + 5, cursorY + 5.8);
  doc.setFont('helvetica', 'bold');
  doc.text(`Total de peças: ${totalPieces} un.`, summaryX + 5, cursorY + 10.8);

  if (includePrices) {
    doc.setDrawColor(...BORDER_LIGHT);
    doc.line(summaryX + 4, cursorY + 13.2, summaryX + summaryWidth - 4, cursorY + 13.2);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...SLATE_900);
    const totalLabel =
      hasAnyPrice && totalOrderValue > 0
        ? formatCurrencyBRL(totalOrderValue)
        : 'Sob Consulta Comercial';
    doc.text('Total Estimado:', summaryX + 5, cursorY + 18.2);
    doc.setTextColor(...ZEIQ_ORANGE);
    doc.text(totalLabel, summaryX + summaryWidth - 4, cursorY + 18.2, { align: 'right' });
  }

  cursorY += summaryBoxHeight + 6;

  const notesBlocks: Array<{ title: string; body: string }> = [];
  const cleanCustomerNotes = sanitizePdfText(order.customer_notes);
  const cleanCommercialNotes = sanitizePdfText(order.commercial_notes);

  if (cleanCustomerNotes) {
    notesBlocks.push({ title: 'OBSERVAÇÕES DO CLIENTE / LOJISTA', body: cleanCustomerNotes });
  }
  if (cleanCommercialNotes) {
    notesBlocks.push({ title: 'ANOTAÇÕES COMERCIAIS', body: cleanCommercialNotes });
  }

  for (const block of notesBlocks) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    const wrapped = doc.splitTextToSize(block.body, contentWidth - 10);
    const blockHeight = 9 + wrapped.length * 3.9;

    if (cursorY + blockHeight > pageHeight - 22) {
      doc.addPage();
      cursorY = 18;
    }

    doc.setFillColor(...BG_LIGHT);
    doc.setDrawColor(...BORDER_LIGHT);
    doc.roundedRect(margin, cursorY, contentWidth, blockHeight, 2, 2, 'FD');
    doc.setFillColor(...SLATE_900);
    doc.rect(margin, cursorY, 1.3, blockHeight, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(...SLATE_900);
    doc.text(block.title, margin + 5, cursorY + 5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(...SLATE_700);
    doc.text(wrapped, margin + 5, cursorY + 9.5);

    cursorY += blockHeight + 4;
  }

  // ==========================================================
  // RODAPÉ PADRONIZADO EM TODAS AS PÁGINAS
  // ==========================================================
  const totalPages = doc.getNumberOfPages();
  const generatedAt = formatDateTimeBR(new Date().toISOString());

  for (let page = 1; page <= totalPages; page++) {
    doc.setPage(page);
    doc.setDrawColor(...BORDER_LIGHT);
    doc.setLineWidth(0.3);
    doc.line(margin, pageHeight - 14, pageWidth - margin, pageHeight - 14);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...SLATE_400);
    doc.text(
      `${siteName}  •  Pedido #${displayOrderNumber}  •  Gerado em ${generatedAt}`,
      margin,
      pageHeight - 9.2
    );
    doc.text(`Página ${page} de ${totalPages}`, pageWidth - margin, pageHeight - 9.2, {
      align: 'right',
    });
  }

  const blob = doc.output('blob');
  return { fileName, blob, title };
}

export async function exportOrderToPdf(
  order: Order,
  options: OrderPdfOptions = {}
): Promise<GeneratedOrderPdf> {
  const generated = await generateOrderPdfDocument(order, options);

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(generated.blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = generated.fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  return generated;
}

export function canSharePdfFiles(): boolean {
  if (typeof navigator === 'undefined' || typeof File === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    const testFile = new File(['%PDF'], 'test.pdf', { type: 'application/pdf' });
    return navigator.canShare({ files: [testFile] });
  } catch {
    return false;
  }
}

export async function shareOrderPdf(
  order: Order,
  options: OrderPdfOptions = {}
): Promise<{ shared: boolean; fileName: string; cancelled?: boolean }> {
  const generated = await generateOrderPdfDocument(order, options);
  const file = new File([generated.blob], generated.fileName, { type: 'application/pdf' });

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: generated.title,
          text: `Espelho do pedido #${order.order_number} — Zeiq Sports`,
          files: [file],
        });
        return { shared: true, fileName: generated.fileName };
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { shared: false, fileName: generated.fileName, cancelled: true };
      }
    }
  }

  // Fallback seguro: baixa o PDF automaticamente
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(generated.blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = generated.fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  return { shared: false, fileName: generated.fileName };
}
