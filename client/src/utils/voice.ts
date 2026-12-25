export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
}

export function startVoiceRecognition(
  onResult: (transcript: string) => void,
  onEnd: () => void,
  onError: (msg: string) => void
): () => void {
  const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SR) {
    onError('Voice input is not supported in this browser.');
    onEnd();
    return () => {};
  }

  const recognition = new SR();
  recognition.lang = 'en-IN';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event: any) => {
    const transcript = event.results?.[0]?.[0]?.transcript;
    if (transcript) onResult(transcript);
  };
  recognition.onerror = (event: any) => {
    onError(event.error ? `Voice error: ${event.error}` : 'Voice input failed.');
  };
  recognition.onend = onEnd;

  recognition.start();
  return () => {
    try {
      recognition.stop();
    } catch {
      // ignore
    }
  };
}

export function speakText(text: string): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const cleaned = text.replace(/[*_`#]/g, '').replace(/₹/g, 'rupees ').slice(0, 400);
    const utter = new SpeechSynthesisUtterance(cleaned);
    utter.lang = 'en-IN';
    utter.rate = 1.05;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech errors
  }
}
