import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import './styles/tokens.css'
import './App.css'
// Depois do App.css de propósito: reestiliza as classes .hub-* com
// tokens e a cascata decide. Inverter esta ordem devolve o visual antigo.
import './styles/hub.css'
// Kit visual das fichas das disciplinas (.forms-scope). Também depois do
// App.css: reveste .panel/.tag/.box/.alert/.psi-* só com tokens.
import './styles/forms.css'
import './styles/clinicPatients.css'
import './styles/appLoading.css'
// Ajuda "Como funciona" e a pergunta de descartar ao fechar janela.
import './styles/overlays.css'
// Assistente da clínica: botão minimizado, painel e cartão da tela inicial.
import './styles/assistant.css'
import App from './App.jsx'
import { SurveyPage } from './SurveyPage.jsx'
import { ConfirmAppointmentPage } from './ConfirmAppointmentPage.jsx'
import { PublicAgendaPage } from './PublicAgendaPage.jsx'
import { PatientPortalPage } from './PatientPortalPage.jsx'
import { InterviewLinkPage } from './InterviewLinkPage.jsx'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { AuthProvider } from './hooks/AuthContext'
import { PatientProvider } from './hooks/PatientContext'
import { installGlobalErrorTelemetry } from './services/telemetry'

// Consulta online (20/10/2026): página do paciente e sala de quem atende
// carregam à parte, com o vídeo do Daily, só quando alguém abre a sala.
// eslint-disable-next-line react-refresh/only-export-components
const OnlineConsultationPage = lazy(() => import('./OnlineConsultationPage.jsx'))
// eslint-disable-next-line react-refresh/only-export-components
const OnlineRoomPage = lazy(() => import('./components/online/OnlineRoomPage.jsx'))

// Documento para assinar (11/12/2026): carrega à parte, só para quem abre o link.
// eslint-disable-next-line react-refresh/only-export-components
const EsignDocumentPage = lazy(() => import('./EsignDocumentPage.jsx'))

installGlobalErrorTelemetry()

// Pesquisa de satisfação, confirmação de agendamento, agenda pública,
// Área do Paciente, link de entrevista e documento para assinar: links
// públicos, sem login.
// Curto-circuita ANTES de montar AuthProvider/PatientProvider — quem abre
// esses links não tem conta no sistema (o paciente entra pela Edge
// Function patient-portal; quem responde a entrevista, por interview-link).
const path = window.location.pathname
const isPublicSurveyRoute = path === '/pesquisa-satisfacao'
const isPublicConfirmRoute = path === '/confirmar-agendamento'
const isPublicAgendaRoute = path === '/agenda-publica'
const isPublicPatientPortalRoute = path === '/area-do-paciente'
const isPublicInterviewRoute = path === '/entrevista'
// Documento para assinar (11/12/2026): o link leva só o token, no #.
const isPublicEsignRoute = path === '/documento'
const isPublicOnlineConsultationRoute = path === '/consulta-online'
// Sala de quem atende: com login (AuthProvider), mas em página própria,
// porque só /consulta-online e /sala-online liberam câmera e microfone.
const isOnlineRoomRoute = path === '/sala-online'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {isPublicOnlineConsultationRoute ? (
      <Suspense fallback={null}>
        <OnlineConsultationPage />
      </Suspense>
    ) : isOnlineRoomRoute ? (
      <AuthProvider>
        <Suspense fallback={null}>
          <OnlineRoomPage />
        </Suspense>
      </AuthProvider>
    ) : isPublicSurveyRoute ? (
      <SurveyPage />
    ) : isPublicConfirmRoute ? (
      <ConfirmAppointmentPage />
    ) : isPublicAgendaRoute ? (
      <PublicAgendaPage />
    ) : isPublicPatientPortalRoute ? (
      <PatientPortalPage />
    ) : isPublicInterviewRoute ? (
      <InterviewLinkPage />
    ) : isPublicEsignRoute ? (
      <Suspense fallback={null}>
        <EsignDocumentPage />
      </Suspense>
    ) : (
      <AuthProvider>
        <PatientProvider>
          <AppErrorBoundary>
            <App />
          </AppErrorBoundary>
        </PatientProvider>
      </AuthProvider>
    )}
  </StrictMode>,
)
