-- Lead Pipeline fase 1, passo 2: documentos de perfil usados pelo matcher/qualifier.
CREATE TABLE profile_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_type TEXT NOT NULL, -- 'cv' | 'profile_md' | 'target_roles' | 'pivot_narrative' | 'offer_preferences'
  content TEXT,
  file_url TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
