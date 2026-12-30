ALTER TABLE projects ADD COLUMN faq_version uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN share_faq boolean NOT NULL DEFAULT true;
