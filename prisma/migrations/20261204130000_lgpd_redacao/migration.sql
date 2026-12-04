-- LGPD: o histórico do candidato continua somente-inserção, com UMA exceção controlada —
-- a redação (anonimização) feita pela rotina de retenção, que liga riale.lgpd_redaction
-- apenas dentro da própria transação. DELETE continua proibido.
CREATE OR REPLACE FUNCTION riale_block_mutation_or_redact() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND current_setting('riale.lgpd_redaction', true) = 'on'
     AND NEW.id = OLD.id AND NEW."candidateId" = OLD."candidateId" AND NEW.type = OLD.type AND NEW."occurredAt" = OLD."occurredAt" THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Tabela % é somente inserção (auditoria/LGPD)', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS candidate_event_immutable ON "CandidateEvent";
CREATE TRIGGER candidate_event_immutable
  BEFORE UPDATE OR DELETE ON "CandidateEvent"
  FOR EACH ROW EXECUTE FUNCTION riale_block_mutation_or_redact();

-- Pesquisa social (AGINCO/sindicância): a observação era copiada para o histórico do candidato,
-- que o gestor da vaga também vê. Remove o texto livre dos registros já existentes (o resultado permanece).
SELECT set_config('riale.lgpd_redaction', 'on', false);
UPDATE "CandidateEvent" SET summary = split_part(summary, ' · ', 1) WHERE type = 'AVALIACAO_EXTERNA' AND summary LIKE '% · %';
SELECT set_config('riale.lgpd_redaction', 'off', false);
