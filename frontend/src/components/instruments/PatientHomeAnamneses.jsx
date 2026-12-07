import { useEffect, useState } from 'react';
import { HOME_ANAMNESES } from '../../data/homeAnamneses';
import { listHomeAnamneseRequests } from '../../services/homeAnamneseService';
import { HomeAnamneseBox } from '../psychology/HomeAnamneseBox';

// Aba "Anamnese em casa" da tela Escalas e entrevistas: a mesma caixa de
// envio da Psicologia, para as duas anamneses. Trazer a resposta para a
// ficha continua só dentro da Psicologia.
export function PatientHomeAnamneses({ patient, discipline, profile, clinicName, onChanged }) {
  const [state, setState] = useState({ loading: true, requests: [], error: '' });
  const [token, setToken] = useState(0);
  const patientId = patient.id;

  useEffect(() => {
    let cancelled = false;
    listHomeAnamneseRequests({ patientId, discipline })
      .then(requests => { if (!cancelled) setState({ loading: false, requests, error: '' }); })
      .catch(err => { if (!cancelled) setState({ loading: false, requests: [], error: err.message }); });
    return () => { cancelled = true; };
  }, [patientId, discipline, token]);

  if (state.loading) return <p className="small" role="status">Carregando anamneses…</p>;
  if (state.error) return <div className="alert" role="alert">{state.error}</div>;

  return HOME_ANAMNESES.map(definition => (
    <div key={definition.id} className="scales-anamnese">
      <h4>{definition.name}</h4>
      <HomeAnamneseBox
        definition={definition}
        patient={patient}
        requests={state.requests.filter(request => request.anamneseId === definition.id)}
        session={{}}
        canImport={false}
        importHint="Para trazer as respostas para a ficha, abra a anamnese dentro da Psicologia."
        profile={profile}
        clinicName={clinicName}
        onChanged={() => { setToken(value => value + 1); onChanged?.(); }}
      />
    </div>
  ));
}

export default PatientHomeAnamneses;
