-- Allow each authenticated user to select only their own avatar objects.
-- Required by Supabase Storage upsert, which checks SELECT as well as INSERT and UPDATE.
create policy "Users can select their own Ofertix avatar"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'ofertix-user-avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
