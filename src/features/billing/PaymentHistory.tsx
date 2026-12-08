import { useI18n } from "../../lib/i18n/use-i18n";
import { Receipt } from "lucide-react";
import {
  dateLabel,
  paymentStatusLabel,
  rubLabel,
  type BillingPayment,
} from "../../lib/billing-api";

/**
 * История платежей свёрнута по умолчанию: в кабинете она нужна для проверки, а не для
 * ежедневного чтения. В заголовке остаётся количество и последний платёж, чтобы состояние
 * было видно без раскрытия.
 */
export function PaymentHistory({ payments }: { payments: BillingPayment[] }) {
  const { t } = useI18n();
  const latest = payments[0];
  return <details className="billing-payments-details">
    <summary>
      <span className="billing-payments-summary">
        <Receipt size={13}/>
        <strong>{t("billing.history.title")}</strong>
        <small>{latest
          ? t("billing.history.latest", { amount: rubLabel(latest.amount), status: paymentStatusLabel(latest.status) })
          : t("billing.history.empty")}</small>
      </span>
      <span className="billing-payments-count">{payments.length || ""}</span>
    </summary>
    {payments.length > 0
      ? <div className="billing-payments">
          {payments.map(payment => <div className="billing-payment" key={payment.invId}>
            <div>
              <strong>{payment.planName} · {rubLabel(payment.amount)}</strong>
              <small>{t("billing.history.invoice", { id: payment.invId, date: dateLabel(payment.createdAt) })}{payment.kind === "renewal" ? t("billing.history.renewal") : ""}</small>
            </div>
            <span className={"billing-payment-status " + payment.status}>{paymentStatusLabel(payment.status)}</span>
          </div>)}
        </div>
      : <div className="billing-empty"><Receipt size={14}/><div><strong>{t("billing.history.none")}</strong><span>{t("billing.history.noneText")}</span></div></div>}
  </details>;
}
