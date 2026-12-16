insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('brand', 'brand', true, 1048576, array['image/png','image/jpeg','image/webp','image/svg+xml'])
on conflict (id) do update set public = true, file_size_limit = 1048576, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists brand_insert on storage.objects;
drop policy if exists brand_update on storage.objects;
drop policy if exists brand_delete on storage.objects;

create policy brand_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'brand' and public.has_ofertix_permission('screen.settings'));
create policy brand_update on storage.objects for update to authenticated
  using (bucket_id = 'brand' and public.has_ofertix_permission('screen.settings'))
  with check (bucket_id = 'brand' and public.has_ofertix_permission('screen.settings'));
create policy brand_delete on storage.objects for delete to authenticated
  using (bucket_id = 'brand' and public.has_ofertix_permission('screen.settings'));
