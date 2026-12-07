import { labSchema, type Lab } from '@lablens/shared';

/**
 * The sample lab used to seed a fresh database.
 *
 * "Deploy a containerized app behind nginx" walks a learner through building
 * an image, running it, and putting nginx in front of it as a reverse proxy.
 */
export const nginxContainerLab: Lab = labSchema.parse({
  id: 'deploy-container-behind-nginx',
  title: 'Deploy a containerized app behind nginx',
  description:
    'Build a small web app into a Docker image, run it as a container, and put an nginx reverse proxy in front of it so the app is reachable on port 80 and survives a container restart.',
  steps: [
    {
      id: 'step-1-author-dockerfile',
      title: 'Write a Dockerfile for the app',
      instructions: [
        'Create a `Dockerfile` in the project root that:',
        '',
        '1. Starts from a Node.js 20 Alpine base image.',
        '2. Copies the application source into `/app`.',
        '3. Installs production dependencies with `npm ci --omit=dev`.',
        '4. Exposes port 3000.',
        '5. Starts the app with `node server.js`.',
        '',
        'Keep the build context small by adding a `.dockerignore` that excludes `node_modules` and `.git`.',
      ].join('\n'),
      expectedCommands: [
        {
          description: 'Create the Dockerfile',
          pattern: '(cat|tee|vi|nano|code)\\s+.*Dockerfile',
          required: true,
        },
        {
          description: 'Create a .dockerignore file',
          pattern: '(cat|tee|vi|nano|code)\\s+.*\\.dockerignore',
          required: false,
        },
      ],
      checks: [
        { kind: 'fileExists', path: 'Dockerfile' },
        { kind: 'fileContains', path: 'Dockerfile', contains: 'FROM node:20-alpine' },
        { kind: 'fileContains', path: 'Dockerfile', contains: 'EXPOSE 3000' },
      ],
    },
    {
      id: 'step-2-build-image',
      title: 'Build the container image',
      instructions: [
        'Build the image and tag it as `lablens/app:1.0`:',
        '',
        '```bash',
        'docker build -t lablens/app:1.0 .',
        '```',
        '',
        'Verify the image exists with `docker images`.',
      ].join('\n'),
      expectedCommands: [
        {
          description: 'Build the image with a tag',
          pattern: 'docker\\s+build\\s+.*-t\\s+\\S+',
          required: true,
        },
        { description: 'List images', pattern: 'docker\\s+images', required: false },
      ],
      checks: [
        { kind: 'commandRan', pattern: 'docker\\s+build\\s+.*-t\\s+\\S+' },
        { kind: 'exitCode', expected: 0 },
      ],
    },
    {
      id: 'step-3-run-container',
      title: 'Run the app as a container',
      instructions: [
        'Start the container in detached mode, publishing port 3000 on the host:',
        '',
        '```bash',
        'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
        '```',
        '',
        'Confirm it is running with `docker ps` and that the app answers with `curl`.',
      ].join('\n'),
      expectedCommands: [
        {
          description: 'Run the container detached with a published port',
          pattern: 'docker\\s+run\\s+.*-d\\b',
          required: true,
        },
        { description: 'Check the port publish flag', pattern: '-p\\s+3000:3000', required: true },
      ],
      checks: [
        { kind: 'commandRan', pattern: 'docker\\s+run\\s+.*-d\\b' },
        { kind: 'commandRan', pattern: 'docker\\s+ps' },
      ],
    },
    {
      id: 'step-4-nginx-config',
      title: 'Write the nginx reverse-proxy config',
      instructions: [
        'Create `/etc/nginx/conf.d/app.conf` that reverse-proxies port 80 to the app container on port 3000:',
        '',
        '```nginx',
        'server {',
        '    listen 80;',
        '    server_name _;',
        '',
        '    location / {',
        '        proxy_pass http://127.0.0.1:3000;',
        '        proxy_set_header Host $host;',
        '        proxy_set_header X-Real-IP $remote_addr;',
        '    }',
        '}',
        '```',
        '',
        'Reload the nginx service so the new config takes effect.',
      ].join('\n'),
      expectedCommands: [
        {
          description: 'Write the nginx site config',
          pattern: '(cat|tee|vi|nano|code)\\s+.*(app\\.conf|nginx\\.conf)',
          required: true,
        },
        {
          description: 'Reload nginx',
          pattern:
            '(nginx\\s+-s\\s+reload|systemctl\\s+reload\\s+nginx|service\\s+nginx\\s+reload)',
          required: true,
        },
      ],
      checks: [
        { kind: 'fileContains', path: '/etc/nginx/conf.d/app.conf', contains: 'proxy_pass' },
        { kind: 'commandRan', pattern: 'nginx\\s+-s\\s+reload|reload\\s+nginx' },
      ],
    },
    {
      id: 'step-5-verify-proxy',
      title: 'Verify traffic reaches the app through nginx',
      instructions: [
        'Request the app through the proxy and confirm it responds:',
        '',
        '```bash',
        'curl -I http://localhost/',
        '```',
        '',
        'You should see an HTTP 200 response. If you get 502, the app container is not running or the proxy target is wrong.',
      ].join('\n'),
      expectedCommands: [
        {
          description: 'Check the proxy endpoint',
          pattern: 'curl\\s+.*http://(localhost|127\\.0\\.0\\.1)',
          required: true,
        },
      ],
      checks: [
        { kind: 'commandRan', pattern: 'curl\\s+.*http://(localhost|127\\.0\\.0\\.1)' },
        { kind: 'exitCode', expected: 0 },
      ],
    },
    {
      id: 'step-6-restart-resilience',
      title: 'Confirm the deployment survives a restart',
      instructions: [
        'Restart the app container and re-check that nginx still serves it:',
        '',
        '```bash',
        'docker restart lablens-app',
        'curl -I http://localhost/',
        '```',
        '',
        'A correct deployment keeps returning HTTP 200 after the restart.',
      ].join('\n'),
      expectedCommands: [
        {
          description: 'Restart the app container',
          pattern: 'docker\\s+restart\\s+\\S+',
          required: true,
        },
        {
          description: 'Re-check the proxy after restart',
          pattern: 'curl\\s+.*http://(localhost|127\\.0\\.0\\.1)',
          required: true,
        },
      ],
      checks: [
        { kind: 'commandRan', pattern: 'docker\\s+restart\\s+\\S+' },
        { kind: 'commandRan', pattern: 'curl\\s+.*http://(localhost|127\\.0\\.0\\.1)' },
      ],
    },
  ],
  referenceSolution: {
    commands: [
      'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
      'printf "node_modules\n.git\n" > .dockerignore',
      'docker build -t lablens/app:1.0 .',
      'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
      'docker ps',
      'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    server_name _;\n\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n    }\n}\nEOF',
      'nginx -t',
      'nginx -s reload',
      'curl -I http://localhost/',
      'docker restart lablens-app',
      'curl -I http://localhost/',
    ],
    files: [
      {
        path: 'Dockerfile',
        content: [
          'FROM node:20-alpine',
          'WORKDIR /app',
          'COPY package*.json ./',
          'RUN npm ci --omit=dev',
          'COPY . .',
          'EXPOSE 3000',
          'CMD ["node", "server.js"]',
          '',
        ].join('\n'),
      },
      {
        path: '.dockerignore',
        content: ['node_modules', '.git', '*.log', ''].join('\n'),
      },
      {
        path: '/etc/nginx/conf.d/app.conf',
        content: [
          'server {',
          '    listen 80;',
          '    server_name _;',
          '',
          '    location / {',
          '        proxy_pass http://127.0.0.1:3000;',
          '        proxy_set_header Host $host;',
          '        proxy_set_header X-Real-IP $remote_addr;',
          '    }',
          '}',
          '',
        ].join('\n'),
      },
    ],
    notes: [
      'The image is built once and tagged, so the run step is reproducible and the tag is explicit.',
      'The container publishes 3000 on the host, which is what nginx proxies to on the same host.',
      'nginx is configured with `proxy_pass http://127.0.0.1:3000` — pointing it at the published host port, not the container name.',
      '`nginx -t` validates the config before the reload, so a syntax error does not take the running server down.',
      'The final restart step proves the deployment is durable rather than a one-off container that happens to be running.',
    ].join('\n'),
  },
});
