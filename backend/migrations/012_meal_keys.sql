ALTER TABLE virtual_keys ADD COLUMN purpose text NOT NULL DEFAULT 'chat' CHECK (purpose IN ('chat','meals'));
