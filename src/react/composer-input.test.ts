import { describe, expect, it } from 'vitest';
import { classifyPaste, looksLikeCode, messageWithSnippets, type PastedSnippet } from './composer-input.js';

const SQL = `SELECT customer_id, SUM(amount_paid) AS total_paid
FROM customer_payments
GROUP BY customer_id;`;


describe('classifyPaste', () => {
  it('recognises SQL, pandas and R', () => {
    expect(classifyPaste(SQL)).toEqual({ kind: 'code', language: 'sql' });
    expect(
      classifyPaste(
        "import pandas as pd\ndf = pd.read_csv('a.csv')\ndf.groupby('team').sum()",
      ),
    ).toEqual({ kind: 'code', language: 'python' });
    expect(
      classifyPaste('library(dplyr)\nx <- df %>%\n  filter(n > 2)'),
    ).toEqual({ kind: 'code', language: 'r' });
  });

  it('recognises commented pandas with method chains', () => {
    const pandas = [
      'import pandas as pd',
      '',
      '# 1. make sure the date column is a real date type',
      "customer_payments['payment_date'] = pd.to_datetime(customer_payments['payment_date'])",
      '',
      "# 2. rank each customer's payments, newest first",
      'customer_payments = customer_payments.sort_values(',
      "    ['customer_id', 'payment_date'], ascending=[True, False]",
      ')',
      "customer_payments['payment_rank'] = customer_payments.groupby('customer_id').cumcount() + 1",
      '',
      "# 3. pull each customer's most recent payment date",
      "latest = customer_payments[customer_payments['payment_rank'] == 1][['customer_id', 'payment_date']]",
      "latest = latest.rename(columns={'payment_date': 'last_payment_date'})",
    ].join('\n');

    expect(classifyPaste(pandas)).toEqual({ kind: 'code', language: 'python' });
  });

  it('recognises markdown and other code', () => {
    expect(classifyPaste('# Notes\n- one\n- two\n- three')).toEqual({
      kind: 'markdown',
    });
    expect(
      classifyPaste('function f() {\n  const x = 1;\n  return x;\n}'),
    ).toEqual({ kind: 'code' });
  });

  it('makes a card of two lines that are code throughout', () => {
    expect(
      classifyPaste(
        'select distinct cp.customer_id\nfrom customer_payments cp',
      ),
    ).toEqual({ kind: 'code', language: 'sql' });
    expect(
      classifyPaste(
        "latest = customer_payments[customer_payments['payment_rank'] == 1][['customer_id', 'payment_date']]\nlatest = latest.rename(columns={'payment_date': 'last_payment_date'})",
      ),
    ).toEqual({ kind: 'code', language: 'python' });
  });

  it('leaves prose and short pastes as text', () => {
    expect(classifyPaste('SELECT * FROM t')).toBeUndefined();
    expect(
      classifyPaste('Why does this fail?\nSELECT * FROM t'),
    ).toBeUndefined();
    expect(
      classifyPaste(
        'I tried this yesterday.\nIt did not work.\nCan you help me see why?',
      ),
    ).toBeUndefined();
  });
});

describe('looksLikeCode', () => {
  it('sees a whole statement on one line as code', () => {
    expect(looksLikeCode('SELECT * FROM customer_payments')).toBe(true);
    expect(looksLikeCode("df.groupby('team').sum()")).toBe(true);
    expect(looksLikeCode('latest = latest.rename(columns={})')).toBe(true);
  });

  it('leaves sentences that mention code alone', () => {
    expect(looksLikeCode('Why does df.groupby() drop my rows?')).toBe(false);
    expect(looksLikeCode('select the best course for me')).toBe(false);
    expect(looksLikeCode('')).toBe(false);
  });
});

describe('messageWithSnippets', () => {
  it('sends the text, then each snippet as its block', () => {
    expect(
      messageWithSnippets('Why is this slow?', [
        { id: 'a', kind: 'code', language: 'sql', text: `${SQL}\n` },
        { id: 'b', kind: 'markdown', text: '- one\n- two' },
      ]),
    ).toBe(`Why is this slow?\n\n\`\`\`sql\n${SQL}\n\`\`\`\n\n- one\n- two`);
  });

  it('fences code that has backticks in it with a longer fence', () => {
    expect(
      messageWithSnippets('', [{ id: 'a', kind: 'code', text: 'a ``` b' }]),
    ).toBe('````\na ``` b\n````');
  });
});
