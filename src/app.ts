import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { loadUser, type AppEnv } from './auth.ts';
import type { Db } from './db.ts';
import { authRoutes } from './routes/auth.ts';
import { gameRoutes } from './routes/games.ts';

export function createApp(db: Db) {
	const app = new Hono<AppEnv>();

	app.use('*', loadUser(db));

	app.get('/', (c) => c.json({ name: 'arcade-api', ok: true }, 200));

	app.route('/api/auth', authRoutes(db));
	app.route('/api/games', gameRoutes(db));

	app.notFound((c) => c.json({ error: 'Not found.' }, 404));

	app.onError((error, c) => {
		if (error instanceof HTTPException) {
			return c.json({ error: error.message }, error.status);
		}
		console.error(error);
		return c.json({ error: 'Something went wrong on the server.' }, 500);
	});

	return app;
}
