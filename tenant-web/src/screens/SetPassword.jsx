import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { setOwnPassword } from '../api/me.js';
import { useAuth } from '../state/AuthContext.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';

// Shown once, right after the first sign in with the starting password your host shared. Nothing else opens until a password of your own is saved.
export default function SetPassword() {
  const { signIn, user, logout } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => {
      if (!current) throw { message: 'Enter the password you just signed in with.' };
      if (next.length < 8) throw { message: 'Use at least 8 characters.' };
      if (next !== again) throw { message: 'The two entries differ.' };
      if (next === current) throw { message: 'Choose a different password from the starting one.' };
      return setOwnPassword({ currentPassword: current, password: next });
    },
    onSuccess: async (res) => {
      signIn({ token: res.token, user });
      setError('');
      await qc.invalidateQueries({ queryKey: ['profile'] });
      navigate('/home', { replace: true });
    },
    onError: (err) => setError(err.status === 403 ? 'The starting password is not right.' : err.message),
  });
  return (
    <div className="app-column">
      <Card title="Set your own password">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); save.mutate(); }} noValidate>
          <p className="muted" style={{ fontSize: 14 }}>Welcome! For your safety, choose your own password before you continue. You will use it every time you sign in with your mobile number.</p>
          <Field label="Starting password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          <Field label="New password" type="password" autoComplete="new-password" hint="At least 8 characters." value={next} onChange={(e) => setNext(e.target.value)} />
          <Field label="Repeat the new password" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save and continue'}</Button>
          <button type="button" className="link-btn" onClick={() => { logout(); navigate('/', { replace: true }); }}>Sign out</button>
        </form>
      </Card>
    </div>
  );
}
