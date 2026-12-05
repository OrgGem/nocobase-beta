const response = await fetch('http://127.0.0.1:8790/health', { signal: AbortSignal.timeout(3000) });
if (!response.ok) process.exitCode = 1;
