import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'runner'))
import pageindex_runner as runner


class TreeSearchTests(unittest.TestCase):
    def test_ollama_uses_native_chat_and_requests_json(self):
        message = SimpleNamespace(content='{"choices":[]}')
        completion = Mock(return_value=SimpleNamespace(choices=[SimpleNamespace(message=message)]))
        env = {"FILE_SEARCH_LLM_PROVIDER": "ollama", "OPENAI_API_BASE": "http://ollama:11434"}
        with patch.dict(sys.modules, {"litellm": SimpleNamespace(completion=completion)}), patch.dict("os.environ", env):
            self.assertEqual(runner.rank_sections("litellm/ollama/example", "leave", []), [])
        options = completion.call_args.kwargs
        self.assertEqual(options["model"], "ollama_chat/example")
        self.assertEqual(options["api_base"], env["OPENAI_API_BASE"])
        self.assertEqual(options["response_format"], {"type": "json_object"})
        self.assertEqual(options["reasoning_effort"], "none")

    def test_model_selects_a_branch_and_page_without_keyword_overlap(self):
        client = Mock(retrieve_model="configured-default")
        client.get_document_structure.return_value = json.dumps([
            {"title": "Employment", "nodes": [
                {"title": "Annual leave", "line_num": 42, "node_id": "leave"},
            ]},
            {"title": "Facilities", "nodes": [{"title": "Parking"}]},
        ])
        client.get_page_content.return_value = '[{"content":"Entitlement is twenty days."}]'
        calls = []

        def completion(**options):
            calls.append(options)
            request = json.loads(options["messages"][1]["content"])
            self.assertEqual(request["query"], "Combien de jours de vacances ?")
            self.assertEqual(options["model"], "openai/company-model")
            self.assertEqual(options["timeout"], 180)
            candidates = request["candidates"]
            if len(calls) == 1:
                self.assertEqual([c["title"] for c in candidates], ["Employment", "Facilities"])
                self.assertEqual(candidates[0]["children"], ["Annual leave"])
            else:
                self.assertEqual([c["title"] for c in candidates], ["Annual leave"])
                self.assertIn("Employment", candidates[0]["path"])
            choices = [
                {"id": 99, "score": 100, "match": True, "doc_id": "forbidden"},
                {"id": 0, "score": 90, "match": len(calls) == 2},
                {"id": 0, "score": 85, "match": True},
            ]
            message = SimpleNamespace(content=json.dumps({"choices": choices}))
            return SimpleNamespace(choices=[SimpleNamespace(message=message)])

        payload = {"doc_ids": ["allowed"], "filenames": {"allowed": "Handbook"},
                   "retrieve_model": "company-model", "query": "Combien de jours de vacances ?", "timeout_ms": 180000}
        with patch.dict(sys.modules, {"litellm": SimpleNamespace(completion=completion)}), \
                patch.dict("os.environ", {"FILE_SEARCH_LLM_PROVIDER": "custom"}):
            results = runner.retrieve(client, payload)["results"]
        self.assertEqual(len(calls), 2)
        client.get_document_structure.assert_called_once_with("allowed")
        client.get_page_content.assert_called_once_with("allowed", "42")
        self.assertEqual(results, [{"doc_id": "allowed", "node_id": "leave", "page": 42,
                                    "title": "Annual leave", "snippet": "Entitlement is twenty days.", "score": 90}])

    def test_empty_or_irrelevant_tree_does_not_read_pages(self):
        client = Mock(retrieve_model="default")
        client.get_document_structure.return_value = '[{"title":"cars"}]'
        rank = Mock(return_value=[])
        for ids in ([], ["allowed"]):
            self.assertEqual(runner.retrieve(client, {"query": "cars", "doc_ids": ids}, rank), {"results": []})
        self.assertEqual(rank.call_count, 1)
        self.assertEqual(rank.call_args.args[0], "default")
        client.get_page_content.assert_not_called()

    def test_multiple_batches_rank_globally_and_read_only_top_k(self):
        client = Mock(retrieve_model="default")
        client.get_document_structure.return_value = json.dumps([
            {"title": str(n), "node_id": str(n), "page": n + 1} for n in range(19)
        ])
        client.get_page_content.return_value = '[]'

        def rank(model, query, candidates):
            return [{"id": c["id"], "score": int(c["title"]) + 1, "match": True} for c in candidates]

        result = runner.retrieve(client, {"query": "example", "doc_ids": ["x"], "limit": 1}, rank)
        self.assertEqual(result["results"][0]["node_id"], "18")
        client.get_page_content.assert_called_once_with("x", "19")

    def test_malformed_model_reply_fails_search(self):
        client = Mock(retrieve_model="default")
        client.get_document_structure.return_value = '[{"title":"cars"}]'
        reply = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="cars"))])
        with patch.dict(sys.modules, {"litellm": SimpleNamespace(completion=Mock(return_value=reply))}):
            with self.assertRaisesRegex(RuntimeError, "invalid ranking"):
                runner.retrieve(client, {"query": "cars", "doc_ids": ["allowed"]})
        client.get_page_content.assert_not_called()


if __name__ == "__main__":
    unittest.main()
