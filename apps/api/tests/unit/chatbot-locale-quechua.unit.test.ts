import { describe, expect, it } from 'vitest';
import {
  FaqCatalogService,
  type FaqDataset,
} from '../../src/modules/chatbot/faq-catalog.service.js';

describe('T044/T045 — US7 Spanish primary language & strict human-reviewed Ayacucho Quechua pilot gating (RF-055)', () => {
  it('serves full Spanish FAQ and returns pilotLanguageAvailable=false with 0 items for unreviewed Quechua', () => {
    const svc = new FaqCatalogService();
    const es = svc.listArticles({ locale: 'es' });
    expect(es.locale).toBe('es');
    expect(es.pilotLanguageAvailable).toBe(true);
    expect(es.items.length).toBeGreaterThanOrEqual(5);

    const qu = svc.listArticles({ locale: 'qu' });
    expect(qu.locale).toBe('qu');
    expect(qu.pilotLanguageAvailable).toBe(false);
    expect(qu.items).toEqual([]);
  });

  it('rejects unreviewed Quechua entries and serves ONLY articles explicitly marked humanReviewedByCompetentSpeaker=true', () => {
    const customDataset: FaqDataset = {
      prototypeDisclaimer: 'Prototipo académico HRA.',
      articles: [
        {
          id: 'qu-unreviewed',
          category: 'CITAS',
          locale: 'qu',
          humanReviewedByCompetentSpeaker: false,
          title: 'Traduccion automatica no revisada',
          answer: 'No debe servirse nunca.',
          procedureSource: 'Draft',
          traditionalFormRoute: '/appointments/new',
        },
        {
          id: 'qu-reviewed',
          category: 'CITAS',
          locale: 'qu',
          humanReviewedByCompetentSpeaker: true,
          title: 'Cita mañakuy (revisado por hablante competente)',
          answer: 'Contenido de prueba sintético revisado.',
          procedureSource: 'Piloto Quechua Ayacuchano Revisado',
          traditionalFormRoute: '/appointments/new',
        },
      ],
    };
    const svc = new FaqCatalogService(customDataset);
    const qu = svc.listArticles({ locale: 'qu' });
    expect(qu.pilotLanguageAvailable).toBe(true);
    expect(qu.items.map((i) => i.id)).toEqual(['qu-reviewed']);
  });
});
