CREATE ROLE tp_directory NOLOGIN NOBYPASSRLS;
GRANT tp_directory TO tp_gateway;
GRANT USAGE ON SCHEMA public TO tp_directory;
GRANT SELECT ON memberships TO tp_directory;
GRANT SELECT(org_id,name) ON organizations TO tp_directory;
CREATE POLICY own_memberships ON memberships FOR SELECT TO tp_directory
  USING (issuer=current_setting('tp.issuer',true) AND subject=current_setting('tp.subject',true));
CREATE POLICY joined_organizations ON organizations FOR SELECT TO tp_directory
  USING (EXISTS(SELECT 1 FROM memberships m WHERE m.org_id=organizations.org_id));
