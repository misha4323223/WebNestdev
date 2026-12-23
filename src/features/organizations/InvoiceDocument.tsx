import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Printer, X } from "lucide-react";
import type { OrgInvoice } from "../../lib/organizations-api";

function docDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" }).format(parsed);
}

function rub(value: number): string {
  return new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

function unitRub(value: number): string {
  return new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(value);
}

function quantity(value: number): string {
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value);
}

/**
 * Печатная форма счёта и акта. Открывается поверх экрана, печатается в PDF
 * средствами браузера; внешних библиотек и отдельного PDF-сервера не нужно.
 */
export function InvoiceDocument({ invoice, kind, onClose }: { invoice: OrgInvoice; kind: "invoice" | "act"; onClose: () => void }) {
  const seller = invoice.seller;
  const months = invoice.periodMonths > 0 ? invoice.periodMonths : 1;
  const credits = Number(invoice.credits) > 0 ? Math.round(Number(invoice.credits)) : 0;
  const isCredit = credits > 0;
  const quantityValue = isCredit ? credits : months;
  const unitLabel = isCredit ? "шт." : "мес.";
  const unitPrice = isCredit ? invoice.amountRub / credits : invoice.amountRub / months;
  const actDate = invoice.actDate ?? invoice.paidAt ?? invoice.issuedAt;
  const title = kind === "invoice"
    ? `Счёт на оплату № ${invoice.number} от ${docDate(invoice.issuedAt)}`
    : `Акт № ${invoice.actNumber || "—"} от ${docDate(actDate)}`;
  const buyerSign = invoice.buyerSignatory || invoice.legalName;

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="invoice-doc-root">
      <div className="invoice-doc-overlay" role="dialog" aria-modal="true" aria-label={title}>
        <div className="invoice-doc-toolbar">
          <strong>{kind === "invoice" ? "Счёт на оплату" : "Акт"} · {kind === "invoice" ? invoice.number : invoice.actNumber}</strong>
          <div>
            <button type="button" className="invoice-doc-btn primary" onClick={() => window.print()}><Printer size={14}/> Печать / PDF</button>
            <button type="button" className="invoice-doc-btn" onClick={onClose}><X size={14}/> Закрыть</button>
          </div>
        </div>

        <article className="invoice-doc">
          <header className="invoice-doc-head">
            <div className="invoice-doc-seller">
              <strong>{seller.fullName}</strong>
              <span>{seller.statusText}</span>
              <span>ИНН {seller.inn}{seller.address ? ` · ${seller.address}` : ""}</span>
              <span>{[seller.email, seller.phone].filter(Boolean).join(" · ")}</span>
            </div>
            <div className="invoice-doc-bank">
              {seller.bankName && <span>Банк: {seller.bankName}</span>}
              {seller.bik && <span>БИК: {seller.bik}</span>}
              {seller.correspondentAccount && <span>Корр. счёт: {seller.correspondentAccount}</span>}
              {seller.settlementAccount && <span>Расчётный счёт: {seller.settlementAccount}</span>}
            </div>
          </header>

          <h1 className="invoice-doc-title">{title}</h1>

          <section className="invoice-doc-parties">
            <div>
              <span className="invoice-doc-label">Поставщик</span>
              <p>{seller.fullName}, ИНН {seller.inn}, {seller.statusText}</p>
            </div>
            <div>
              <span className="invoice-doc-label">Покупатель</span>
              <p>
                {invoice.legalName}, ИНН {invoice.inn}
                {invoice.kpp ? `, КПП ${invoice.kpp}` : ""}
                {invoice.buyerAddress ? `, ${invoice.buyerAddress}` : ""}
              </p>
            </div>
            {kind === "invoice" && (
              <div>
                <span className="invoice-doc-label">Основание</span>
                <p>Публичная оферта (договор) на использование платформы NestDev.</p>
              </div>
            )}
          </section>

          <table className="invoice-doc-table">
            <thead>
              <tr>
                <th>№</th>
                <th>Наименование услуги</th>
                <th>Кол-во</th>
                <th>Ед.</th>
                <th>Цена, ₽</th>
                <th>Сумма, ₽</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>1</td>
                <td>{invoice.description || invoice.planName || "Доступ к платформе NestDev"}</td>
                <td>{quantity(quantityValue)}</td>
                <td>{unitLabel}</td>
                <td>{unitRub(unitPrice)}</td>
                <td>{rub(invoice.amountRub)}</td>
              </tr>
            </tbody>
          </table>

          <div className="invoice-doc-totals">
            <div><span>Итого:</span><strong>{rub(invoice.amountRub)} ₽</strong></div>
            <div><span>НДС:</span><span>{seller.vatNote || "НДС не облагается"}</span></div>
            {kind === "invoice"
              ? <div className="invoice-doc-grand"><span>Всего к оплате:</span><strong>{rub(invoice.amountRub)} ₽</strong></div>
              : <div className="invoice-doc-grand"><span>Всего оказано услуг на сумму:</span><strong>{rub(invoice.amountRub)} ₽</strong></div>}
          </div>

          {kind === "act" && (
            <p className="invoice-doc-text">
              Услуги оказаны в полном объёме и приняты без претензий по объёму, качеству и срокам. Оплата по счёту № {invoice.number}
              {invoice.paidAt ? ` произведена ${docDate(invoice.paidAt)}` : ""}.
            </p>
          )}

          {kind === "invoice" && (
            <p className="invoice-doc-text">
              Счёт действителен для оплаты в течение 5 банковских дней. Назначение платежа: «Оплата по счёту № {invoice.number} от {docDate(invoice.issuedAt)}».
              {isCredit
                ? " После оплаты нажмите «Я оплатил» в кабинете компании — кредиты начислятся после подтверждения поступления денег."
                : " После оплаты нажмите «Я оплатил» в кабинете компании — доступ продлится после подтверждения поступления денег."}
            </p>
          )}

          <footer className="invoice-doc-signs">
            <div>
              <span className="invoice-doc-label">{kind === "act" ? "Услуги оказал" : "Поставщик"}</span>
              <p>{seller.fullName} ____________________</p>
            </div>
            <div>
              <span className="invoice-doc-label">{kind === "act" ? "Услуги принял" : "Покупатель"}</span>
              <p>{buyerSign} ____________________</p>
            </div>
          </footer>
        </article>
      </div>
    </div>,
    document.body,
  );
}
