import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';

/** The certificate search. `primary` makes it the screen's main action. */
export function NumberForm({ current, label, primary }: { current?: string; label: string; primary?: boolean }) {
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [missing, setMissing] = useState(false);

  function check(event: FormEvent) {
    event.preventDefault();
    const number = value.trim().toUpperCase();
    setMissing(!number);
    if (number && number !== current) navigate(`/verify/${encodeURIComponent(number)}`);
  }

  return (
    <form className={primary ? 'search search-primary' : 'search'} onSubmit={check} noValidate>
      <label htmlFor="certificate-number">{label}</label>
      <div className="search-row">
        <input
          id="certificate-number"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          placeholder="DIVA-2026-000123"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={missing || undefined}
          aria-describedby={missing ? 'number-error' : undefined}
        />
        <button type="submit" className={primary ? 'button button-primary' : 'button'}>
          Check certificate
        </button>
      </div>
      {missing && (
        <p id="number-error" className="form-error" role="alert">
          Enter the number printed on the certificate.
        </p>
      )}
    </form>
  );
}
