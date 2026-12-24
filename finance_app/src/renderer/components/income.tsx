import { api, useAction } from '../lib/api';
import { Card, DataTable, ErrorText, Money } from './ui';
import { FREQUENCY_LABEL } from '@domain/periods';
import type { ApiOutput } from '../../main/api';

type Choice = ApiOutput<'forecast.assumptions'>['income'][number];

export const INCOME_KIND_LABEL: Record<string, string> = {
  employment: 'Pay', business: 'Business income', 'investment-income': 'Investment income', government: 'Government payment', 'super-income': 'Super income', 'other-income': 'Income', 'savings-interest': 'Interest (assumed)',
};

/** Choose which income is spending money. The choice is saved, and shared by the cash-flow calendar, forecast and scenarios. */
export function IncomeChoices({ income }: { income: Choice[] }) {
  const choose = useAction(async (id: string, counted: boolean) => { await api('forecast.setIncome', { id, counted }); });
  if (!income.length) return null;
  return (
    <Card title="Which income is spending money?" sub="Tick the income you live on. Anything unticked stays in your savings or investments: it still counts towards your position, but not your cash flow.">
      <DataTable rows={income} rowKey={(i) => i.id} columns={[
        { key: 'c', header: 'Count it', width: '80px', render: (i) => <input type="checkbox" aria-label={`Count ${i.name} as spending money`} checked={i.counted} disabled={choose.pending} onChange={(e) => void choose.run(i.id, e.target.checked)} /> },
        { key: 'n', header: 'Income', render: (i) => <span>{i.name}<div className="muted small">{INCOME_KIND_LABEL[i.kind] ?? 'Income'} · {i.source}</div></span> },
        { key: 'a', header: 'Amount', num: true, render: (i) => <span><Money cents={i.amountCents} /><div className="muted small">{FREQUENCY_LABEL[i.frequency].toLowerCase()}</div></span> },
        { key: 'w', header: 'Where it goes', render: (i) => (i.counted ? 'Your cash flow' : i.staysIn === 'investments' ? 'Stays invested' : 'Stays in savings') },
      ]} />
      <ErrorText error={choose.error} />
      <p className="small muted">Planning for retirement? Leave these as they are now and add a Retirement scenario on the Forecast screen: it switches this income on from the date you choose.</p>
    </Card>
  );
}
