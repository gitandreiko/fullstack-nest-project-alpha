import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, apiResponse } from '../../../shared/api';
import { Layout } from '../../../widgets/layout';

export function ProjectPage() {
	const { id } = useParams();
	const [project, setProject] = useState<any>();
	const [documents, setDocuments] = useState<any[]>([]);
	const [searchQuery, setSearchQuery] = useState('');
	const [searchError, setSearchError] = useState('');
	const [isSearching, setIsSearching] = useState(false);
	const [title, setTitle] = useState('');
	const [content, setContent] = useState('');
	const [error, setError] = useState<string | null>(null);
	const [exporting, setExporting] = useState(false);
	const [exportError, setExportError] = useState('');
	const load = () =>
		api('/projects/' + id)
			.then((data) => {
				setProject(data);
				setDocuments(data.documents);
			})
			.catch((error) => setError(error.message));

	useEffect(() => {
		load();
	}, [id]);

	useEffect(() => {
		const query = searchQuery.trim();

		if (!project || query.length < 2) {
			return;
		}

		const controller = new AbortController();
		const timeout = window.setTimeout(() => {
			setIsSearching(true);
			setSearchError('');

			api(`/workspaces/${project.workspaceId}/documents/search?q=${encodeURIComponent(query)}`, {
				signal: controller.signal,
			})
				.then(setDocuments)
				.catch((error) => {
					if (!controller.signal.aborted) {
						setSearchError(error.message);
					}
				})
				.finally(() => {
					if (!controller.signal.aborted) {
						setIsSearching(false);
					}
				});
		}, 300);

		return () => {
			window.clearTimeout(timeout);
			controller.abort();
		};
	}, [project, searchQuery]);

	if (error) {
		return (
			<Layout>
				<p>!Ошибка: {error}</p>
			</Layout>
		);
	}

	if (!project) {
		return (
			<Layout>
				<p>Загрузка...</p>
			</Layout>
		);
	}

	async function exportCsv() {
		setExporting(true);
		setExportError('');
		try {
			const response = await apiResponse(`/workspaces/${project.workspaceId}/documents/export.csv`);
			const url = URL.createObjectURL(await response.blob());
			const link = document.createElement('a');
			link.href = url;
			link.download = 'documents.csv';
			link.click();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
		} catch (error) {
			setExportError(error instanceof Error ? error.message : 'Не удалось скачать CSV');
		} finally {
			setExporting(false);
		}
	}

	return (
		<Layout>
			<Link to="/projects">← Проекты</Link>
			<h1>{project.name}</h1>
			<p>{project.description}</p>
			<button disabled={exporting || project.id !== id} onClick={exportCsv}>
				{exporting ? 'Подготовка CSV…' : 'Скачать CSV рабочей области'}
			</button>
			{exportError && (
				<p className="error" role="alert">
					{exportError}
				</p>
			)}
			<h2>Документы ({documents.length})</h2>
			<input
				type="search"
				placeholder="Поиск документов по заголовку"
				aria-label="Поиск документов по заголовку"
				value={searchQuery}
				onChange={(event) => {
					const value = event.target.value;
					const query = value.trim();

					setSearchQuery(value);

					if (query.length < 2) {
						setDocuments(project.documents);
						setSearchError(query.length === 1 ? 'Введите минимум два символа' : '');
						setIsSearching(false);
					}
				}}
			/>
			{isSearching && <p>Поиск...</p>}
			{searchError && <p className="error">{searchError}</p>}
			{!isSearching && !searchError && searchQuery.trim().length >= 2 && documents.length === 0 && (
				<p>Документы не найдены</p>
			)}
			{documents.map((doc: any) => (
				<Link className="doc" to={`/documents/${doc.id}`} key={doc.id}>
					<b>{doc.title}</b>
					<span>
						{doc.status} · {doc.author.name}
					</span>
				</Link>
			))}
			<section className="card">
				<h2>Новый документ</h2>
				<input
					placeholder="Заголовок"
					value={title}
					onChange={(event) => setTitle(event.target.value)}
				/>
				<textarea
					placeholder="Содержание"
					value={content}
					onChange={(event) => setContent(event.target.value)}
				/>
				<button
					onClick={async () => {
						await api(`/projects/${id}/documents`, {
							method: 'POST',
							body: JSON.stringify({
								title,
								content,
								status: 'DRAFT',
							}),
						});
						setTitle('');
						setContent('');
						load();
					}}
				>
					Создать
				</button>
			</section>
		</Layout>
	);
}
