import { describe, expect, it } from 'vitest';

import { resolverAmbientes } from '@/hooks/useAmbientes';

describe('resolverAmbientes', () => {
  it('con DEV trabaja sobre DEV y muestra PROD solo si está configurado', () => {
    expect(resolverAmbientes(['DEV'])).toEqual({ conDev: true, base: 'DEV', configurados: ['DEV'] });
    expect(resolverAmbientes(['PROD', 'DEV'])).toEqual({ conDev: true, base: 'DEV', configurados: ['DEV', 'PROD'] });
  });

  it('sin DEV (un solo workspace o sin configurar) trabaja sobre PROD', () => {
    expect(resolverAmbientes(['PROD'])).toEqual({ conDev: false, base: 'PROD', configurados: ['PROD'] });
    expect(resolverAmbientes([])).toEqual({ conDev: false, base: 'PROD', configurados: ['PROD'] });
  });
});
