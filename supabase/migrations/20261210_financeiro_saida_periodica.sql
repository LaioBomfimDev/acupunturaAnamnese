-- ============================================================
-- Financeiro: saída fixa a cada N meses (trimestral, anual, 5 em 5)
--
-- Até aqui a saída fixa era por mês, semana ou quinzena. IPTU, alvarás e
-- conselho (anuais), dedetização (trimestral) e a manutenção do ar
-- condicionado (de 5 em 5 meses) pedem um intervalo em meses.
--
-- `every_months` vale só para `frequency = 'monthly'`: 1 = todo mês (o que
-- já existe, sem mudar nada), 3 = trimestral, 12 = anual. Os vencimentos
-- contam a partir do mês de `starts_on`, que passa a ser o primeiro
-- vencimento. A conta dos vencimentos continua na tela
-- (`recurringOccurrences`); o banco só guarda e confere o formato.
-- Aditiva e reversível (DROP COLUMN).
-- ============================================================

ALTER TABLE public.finance_recurring_expenses
  ADD COLUMN IF NOT EXISTS every_months SMALLINT NOT NULL DEFAULT 1;

ALTER TABLE public.finance_recurring_expenses
  DROP CONSTRAINT IF EXISTS finance_recurring_expenses_every;
ALTER TABLE public.finance_recurring_expenses
  ADD CONSTRAINT finance_recurring_expenses_every CHECK (
    every_months BETWEEN 1 AND 60
    AND (every_months = 1 OR frequency = 'monthly')
  );

SELECT
  EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'finance_recurring_expenses' AND column_name = 'every_months') AS coluna_criada,
  (SELECT count(*) FROM public.finance_recurring_expenses WHERE every_months <> 1) AS saidas_que_mudaram;
