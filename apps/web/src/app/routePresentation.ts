export function routePresentation(path: string) {
  if (path.includes('/reportes/estadisticas'))
    return {
      section: 'Estadísticas y predicciones',
      description:
        'Indicadores en tiempo real, personas con citas reservadas, ocupación y proyección de demanda.',
    };
  if (path.includes('/reportes/'))
    return {
      section: 'Reportes y seguimiento',
      description: 'Consulta y exporta información administrativa según tus permisos.',
    };
  if (path.includes('/admin/referencias'))
    return {
      section: 'Referencias recibidas',
      description: 'Recepción, revisión y programación de referencias en el HRA.',
    };
  if (path.includes('/admin/programacion'))
    return {
      section: 'Programación médica',
      description: 'Organiza turnos, cupos y excepciones de la atención.',
    };
  if (path.includes('/admin/pacientes'))
    return {
      section: 'Gestión de pacientes',
      description: 'Consulta autorizada y mantenimiento del registro administrativo.',
    };
  if (path.includes('/admin/citas'))
    return {
      section: 'Admisión HRA',
      description: 'Gestiona las citas y las reservas asistidas en un solo lugar.',
    };
  if (path.includes('/admin/notificaciones'))
    return {
      section: 'Notificaciones',
      description: 'Seguimiento de avisos administrativos y su estado de entrega.',
    };
  if (path.includes('/admin/'))
    return {
      section: 'Administración HRA',
      description: 'Herramientas de gestión y seguridad según el acceso autorizado.',
    };
  if (path.includes('/mis-referencias'))
    return {
      section: 'Mi atención',
      description: 'Sigue el estado administrativo de tus referencias recibidas.',
    };
  if (path.includes('/mis-citas'))
    return {
      section: 'Mi atención',
      description: 'Tus citas, su vigencia y los tickets de atención.',
    };
  if (path.includes('/medicos'))
    return {
      section: 'Médicos y especialidades',
      description: 'Conoce a los especialistas del HRA, sus consultorios y saca tu cita en línea.',
    };
  if (path.includes('/testimonios'))
    return {
      section: 'Referencias de pacientes',
      description: 'Experiencias de pacientes atendidos en el Hospital Regional de Ayacucho.',
    };
  if (path.includes('/sobre-nosotros'))
    return {
      section: 'Sobre nosotros',
      description: 'Misión, visión, horarios y canales del Hospital Regional de Ayacucho.',
    };
  if (path.includes('/distracciones'))
    return {
      section: 'Distracciones',
      description: 'Sala de espera interactiva con mini-juegos saludables para relajarte.',
    };
  if (path.includes('/disponibilidad') || path.includes('/reservar'))
    return {
      section: 'Sacar Cita',
      description: 'Encuentra un cupo, elige tu médico, revisa los datos y confirma tu atención.',
    };
  if (path.includes('/mi-portal'))
    return {
      section: 'Mi atención',
      description: 'Tus citas y trámites, con información clara en cada paso.',
    };
  return {
    section: 'Hospital Regional de Ayacucho',
    description: 'Atención administrativa más cercana, clara y sencilla.',
  };
}

export function accessPresentation(path: string) {
  if (path === '/register')
    return {
      eyebrow: 'EMPIEZA AQUÍ',
      title: 'Tu atención comienza con una cuenta.',
      description:
        'Un acceso para consultar tus citas, seguir tus referencias y gestionar tus preferencias.',
      steps: ['Crea tu cuenta', 'Verifica tu correo', 'Accede a tus trámites'],
    };
  if (path.includes('/recovery'))
    return {
      eyebrow: 'RECUPERA TU ACCESO',
      title: 'Volvamos a conectarte con tu atención.',
      description:
        'Sigue las indicaciones enviadas a tu correo para recuperar el acceso de forma segura.',
      steps: ['Solicita el enlace', 'Revisa tu correo', 'Actualiza tu contraseña'],
    };
  if (path === '/verify-contact')
    return {
      eyebrow: 'UN PASO MÁS',
      title: 'Verifica tu correo y continúa.',
      description:
        'La verificación permite que accedas a tu cuenta y recibas los avisos que autorices.',
      steps: ['Revisa tu correo', 'Abre el enlace recibido', 'Inicia sesión'],
    };
  if (path.startsWith('/mfa/'))
    return {
      eyebrow: 'ACCESO PROTEGIDO',
      title: 'Una verificación adicional para tu tranquilidad.',
      description:
        'Utiliza tu aplicación de autenticación para completar el acceso a las funciones protegidas.',
      steps: ['Abre tu autenticador', 'Ingresa el código', 'Continúa de forma segura'],
    };
  return {
    eyebrow: 'BIENVENIDO AL HRA',
    title: 'Más cerca de tu próxima atención.',
    description:
      'Consulta tus citas y referencias en un espacio pensado para acompañarte, paso a paso.',
    steps: ['Accede con tu correo', 'Encuentra tu atención', 'Consulta tu ticket'],
  };
}
