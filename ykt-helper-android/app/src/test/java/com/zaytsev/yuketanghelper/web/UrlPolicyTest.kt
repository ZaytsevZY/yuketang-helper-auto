package com.zaytsev.yuketanghelper.web

import com.zaytsev.yuketanghelper.model.Environment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlPolicyTest {
    @Test
    fun acceptsOnlyHttpsYuketangHosts() {
        assertTrue(UrlPolicy.isAllowed("https://www.yuketang.cn/web"))
        assertTrue(UrlPolicy.isAllowed("https://school.yuketang.cn/path"))
        assertFalse(UrlPolicy.isAllowed("http://www.yuketang.cn/web"))
        assertFalse(UrlPolicy.isAllowed("https://yuketang.cn.example.com/web"))
        assertFalse(UrlPolicy.isAllowed("javascript:alert(1)"))
    }

    @Test
    fun eachServerHasItsOwnLoginAndClassroomSocket() {
        val hosts = mapOf(
            Environment.STANDARD to "www",
            Environment.PRO to "pro",
            Environment.CHANGJIANG to "changjiang",
            Environment.HUANGHE to "huanghe",
        )
        assertEquals(hosts.keys, Environment.entries.toSet())
        hosts.forEach { (server, subdomain) ->
            assertEquals("https://$subdomain.yuketang.cn/web", server.startUrl)
            assertTrue(UrlPolicy.isAllowed(server.startUrl))
            assertEquals("wss://$subdomain.yuketang.cn/wsapp/", server.webSocketUrl)
        }
    }

    @Test
    fun detectsExternalSchemes() {
        assertTrue(UrlPolicy.isExternalScheme("weixin://login"))
        assertFalse(UrlPolicy.isExternalScheme("https://www.yuketang.cn"))
    }
}
